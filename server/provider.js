// Scopes the local server to a user-configured, OpenAI-compatible model.
export function compatible(env) {
  const model = env.LLM_MODEL || 'Qwen3-4B-Q4_K_M';
  const base = (env.LLM_BASE_URL || 'http://127.0.0.1:18467/v1').replace(/\/$/, '');
  const local = ['127.0.0.1', 'localhost'].includes(new URL(base).hostname);
  return {
    model,
    name: local ? 'llama.cpp' : 'OpenAI-compatible',
    async complete({ messages, tools, mode, signal }) {
      const response = await fetch(base + '/chat/completions', {
        method: 'POST',
        signal,
        headers: {
          'content-type': 'application/json',
          ...(env.LLM_KEY ? { authorization: 'Bearer ' + env.LLM_KEY } : {}),
        },
        body: JSON.stringify({
          model,
          messages,
          temperature: 0,
          max_tokens: 512,
          ...(local ? { chat_template_kwargs: { enable_thinking: false } } : {}),
          ...(mode === 'required'
            ? { tools, parallel_tool_calls: false, tool_choice: 'required' }
            : {}),
        }),
      });
      if (!response.ok)
        throw Object.assign(Error('上游模型调用失败 ' + response.status), { status: response.status });
      const data = await response.json();
      return { ...data.choices[0].message, usage: data.usage };
    },
  };
}
export async function runtime(env) {
  if (env.GEMINI_API_KEY) return (await import('./gemini.js')).gemini(env);
  return compatible(env);
}
