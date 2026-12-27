// Native generateContent. Keep signed parts in the request history only.
function history(messages) {
  const contents = [],
    system = [];
  function appendUser(parts) {
    const last = contents.at(-1);
    if (last?.role === 'user') last.parts.push(...parts);
    else contents.push({ role: 'user', parts });
  }
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (msg.role === 'system') {
      system.push({ text: msg.content });
    } else if (msg.role === 'user') {
      appendUser([{ text: msg.content }]);
    } else if (msg.role === 'assistant') {
      // Never rebuild, merge or reorder model parts. A signature may be on
      // the first of several parallel calls, or on a separate text part.
      const parts = msg.geminiParts ?? [{ text: msg.content }];
      const native = parts.filter((p) => p.functionCall).map((p) => p.functionCall);
      const calls = msg.tool_calls ?? [];
      if (native.length !== calls.length) throw Error('Gemini 工具调用历史不完整');
      contents.push({ role: 'model', parts });
      if (!calls.length) continue;

      const results = new Map();
      while (messages[i + 1]?.role === 'tool') {
        const result = messages[++i];
        if (results.has(result.tool_call_id)) throw Error('重复的 Gemini 工具结果');
        results.set(result.tool_call_id, result);
      }
      if (results.size !== calls.length) throw Error('Gemini 工具结果数量不符');
      appendUser(
        calls.map((call, j) => {
          const { name, id } = native[j];
          const result = results.get(call.id);
          if (
            !result ||
            call.function.name !== name ||
            (id && id !== call.id) ||
            (result.name && result.name !== name)
          )
            throw Error('Gemini 工具结果与请求不符');
          results.delete(call.id);
          let data;
          try {
            data = JSON.parse(result.content);
          } catch {
            data = result.content;
          }
          const response =
            data && typeof data === 'object' && !Array.isArray(data) ? data : { result: data };
          // A locally assigned call ID only correlates chat messages in this app.
          return { functionResponse: { name, ...(id ? { id } : {}), response } };
        }),
      );
    } else {
      throw Error('不支持的 Gemini 消息类型');
    }
  }
  return { contents, ...(system.length ? { systemInstruction: { parts: system } } : {}) };
}

function declaration({ function: { name, description, parameters } }) {
  // JSON Schema preserves additionalProperties and lowercase type names.
  const fn = { name, description };
  if (parameters && Object.keys(parameters.properties ?? {}).length)
    fn.parametersJsonSchema = parameters;
  return fn;
}

export function gemini(env = {}) {
  const model = env.GEMINI_MODEL?.trim().replace(/^models\//, '') || 'gemini-3.5-flash-lite';
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(model)) throw Error('无效的 Gemini 模型名称');
  const key = env.GEMINI_API_KEY?.trim();
  return {
    name: 'Gemini',
    model,
    async complete({ messages, tools = [], mode, signal }) {
      if (!key) throw Error('未配置 GEMINI_API_KEY');
      signal?.throwIfAborted();
      // The model's output budget includes thinking tokens as well as the short verdict.
      const body = { ...history(messages), generationConfig: { maxOutputTokens: 2048 } };
      if (mode === 'required' && tools.length) {
        body.tools = [{ functionDeclarations: tools.map(declaration) }];
        body.toolConfig = { functionCallingConfig: { mode: 'ANY' } };
      } else if (mode !== 'none') {
        throw Error('无效的 Gemini 工具配置');
      }
      const response = await fetch(
        'https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent',
        {
          method: 'POST',
          redirect: 'error',
          signal,
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
          body: JSON.stringify(body),
        },
      );
      // The upstream error body may echo prompt data. Do not log or forward it.
      if (!response.ok)
        throw Object.assign(Error('Gemini HTTP ' + response.status), { status: response.status });
      let payload;
      try {
        payload = await response.json();
      } catch {
        signal?.throwIfAborted();
        throw Error('无效的 Gemini 响应');
      }
      const candidate = payload?.candidates?.[0];
      const parts = candidate?.content?.parts;
      if (
        !Array.isArray(parts) ||
        !parts.length ||
        (candidate.finishReason && candidate.finishReason !== 'STOP')
      ) {
        throw Error('Gemini 未返回完整答复');
      }
      const reply = {
        content: parts
          .filter((p) => !p.thought && typeof p.text === 'string')
          .map((p) => p.text)
          .join(''),
        geminiParts: parts,
      };
      const calls = parts
        .filter((p) => p.functionCall)
        .map(({ functionCall: fn }, index) => ({
          id: fn.id || 'gemini_' + messages.length + '_' + index,
          type: 'function',
          function: { name: fn.name, arguments: JSON.stringify(fn.args ?? {}) },
        }));
      if (calls.length) reply.tool_calls = calls;
      const usage = payload.usageMetadata;
      if (usage)
        reply.usage = {
          prompt_tokens: usage.promptTokenCount,
          completion_tokens: (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0),
        };
      return reply;
    },
  };
}
