// Native generateContent. Keep signed parts in the request history only.
// Translate chat history into Gemini turns while keeping each tool result with its request.
function history(messages) {
  // Collect the conversation and system instructions separately for the native request.
  const contents = [],
    system = [];
  // Attach tool results and follow-up instructions to the same user turn when adjacent.
  function appendUser(parts) {
    // Only the most recent turn can accept more user parts.
    const last = contents.at(-1);
    if (last?.role === 'user') last.parts.push(...parts);
    else contents.push({ role: 'user', parts });
  }
  // Advance the cursor past any tool replies consumed with their assistant message.
  for (let i = 0; i < messages.length; i++) {
    // The message role determines whether this becomes an instruction, user turn or model turn.
    const msg = messages[i];
    if (msg.role === 'system') {
      system.push({ text: msg.content });
    } else if (msg.role === 'user') {
      appendUser([{ text: msg.content }]);
    } else if (msg.role === 'assistant') {
      // Never rebuild, merge or reorder model parts. A signature may be on
      // the first of several parallel calls, or on a separate text part.
      const parts = msg.geminiParts ?? [{ text: msg.content }];
      // Extract native calls in order and compare them with the agent's normalized list.
      const native = parts.filter((p) => p.functionCall).map((p) => p.functionCall);
      // These normalized calls carry the local IDs used by chat-style tool replies.
      const calls = msg.tool_calls ?? [];
      if (native.length !== calls.length) throw Error('Gemini 工具调用历史不完整');
      contents.push({ role: 'model', parts });
      if (!calls.length) continue;

      // Index replies by call ID so results can arrive in a different order.
      const results = new Map();
      while (messages[i + 1]?.role === 'tool') {
        // Consume the next tool message once and reject duplicate replies.
        const result = messages[++i];
        if (results.has(result.tool_call_id)) throw Error('重复的 Gemini 工具结果');
        results.set(result.tool_call_id, result);
      }
      if (results.size !== calls.length) throw Error('Gemini 工具结果数量不符');
      appendUser(
        // Rebuild function responses in the original call order.
        calls.map((call, j) => {
          // Check the native name and optional ID against the result found by the agent's ID.
          const { name, id } = native[j];
          // Recover the reply by ID even if tools finished in a different order.
          const result = results.get(call.id);
          if (
            !result ||
            call.function.name !== name ||
            (id && id !== call.id) ||
            (result.name && result.name !== name)
          )
            throw Error('Gemini 工具结果与请求不符');
          results.delete(call.id);
          // Decode structured tool output while preserving plain text on parse failure.
          let data;
          try {
            data = JSON.parse(result.content);
          } catch {
            data = result.content;
          }
          // Gemini expects an object, so wrap scalar and array results in a result field.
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

// Convert an agent tool definition into a Gemini function declaration.
function declaration({ function: { name, description, parameters } }) {
  // JSON Schema preserves additionalProperties and lowercase type names.
  // Start with the function identity and omit the schema for tools with no arguments.
  const fn = { name, description };
  if (parameters && Object.keys(parameters.properties ?? {}).length)
    fn.parametersJsonSchema = parameters;
  return fn;
}

// Build a native provider that both the local server and the hosted Worker can use.
export function gemini(env = {}) {
  // Accept a bare model ID or strip the models/ prefix before validating the URL segment.
  const model = env.GEMINI_MODEL?.trim().replace(/^models\//, '') || 'gemini-3.5-flash-lite';
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(model)) throw Error('无效的 Gemini 模型名称');
  // Keep the trimmed key in this closure and check it only when inference starts.
  const key = env.GEMINI_API_KEY?.trim();
  return {
    name: 'Gemini',
    model,
    // Send one turn and translate the native candidate into the agent's reply format.
    async complete({ messages, tools = [], mode, signal }) {
      if (!key) throw Error('未配置 GEMINI_API_KEY');
      signal?.throwIfAborted();
      // The model's output budget includes thinking tokens as well as the short verdict.
      const body = { ...history(messages), generationConfig: { maxOutputTokens: 2048 } };
      // Only the selection turn declares tools and requires a function call.
      if (mode === 'required' && tools.length) {
        body.tools = [{ functionDeclarations: tools.map(declaration) }];
        body.toolConfig = { functionCallingConfig: { mode: 'ANY' } };
      } else if (mode !== 'none') {
        throw Error('无效的 Gemini 工具配置');
      }
      // Post to the configured model and reject redirects on this authenticated request.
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
      // Parse the response once and preserve cancellation if reading the body fails.
      let payload;
      try {
        payload = await response.json();
      } catch {
        signal?.throwIfAborted();
        throw Error('无效的 Gemini 响应');
      }
      // Require usable parts from the first candidate and reject explicit non-STOP finishes.
      const candidate = payload?.candidates?.[0];
      // Read the candidate as ordered parts so native tool calls survive the next turn.
      const parts = candidate?.content?.parts;
      if (
        !Array.isArray(parts) ||
        !parts.length ||
        (candidate.finishReason && candidate.finishReason !== 'STOP')
      ) {
        throw Error('Gemini 未返回完整答复');
      }
      // Join only visible text for the answer and retain all signed parts for the next turn.
      const reply = {
        content: parts
          // Exclude internal reasoning parts before joining the user-facing text.
          .filter((p) => !p.thought && typeof p.text === 'string')
          .map((p) => p.text)
          .join(''),
        geminiParts: parts,
      };
      // Extract function calls and assign local IDs only when Gemini omitted them.
      const calls = parts
        .filter((p) => p.functionCall)
        // Use a local correlation ID when the provider leaves the native call ID out.
        .map(({ functionCall: fn }, index) => ({
          id: fn.id || 'gemini_' + messages.length + '_' + index,
          type: 'function',
          function: { name: fn.name, arguments: JSON.stringify(fn.args ?? {}) },
        }));
      if (calls.length) reply.tool_calls = calls;
      // Count thinking tokens alongside answer tokens when reporting output usage.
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
