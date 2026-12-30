// Scopes the local server to a user-configured, OpenAI-compatible model.
export function compatible(env) {
  // Default to the sample Qwen model and trim the endpoint slash before adding the route.
  const model = env.LLM_MODEL || 'Qwen3-4B-Q4_K_M';
  // Remove the trailing slash before appending the chat completions route.
  const base = (env.LLM_BASE_URL || 'http://127.0.0.1:18467/v1').replace(/\/$/, '');
  // Use the llama.cpp label and template options only for localhost and 127.0.0.1.
  const local = ['127.0.0.1', 'localhost'].includes(new URL(base).hostname);
  return {
    model,
    name: local ? 'llama.cpp' : 'OpenAI-compatible',
    // Run one agent turn with the supplied messages and cancellation signal.
    async complete({ messages, tools, mode, signal }) {
      // Send credentials only when configured and expose tools only on the selection turn.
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
      // Pass the first assistant message and request usage back to the agent together.
      const data = await response.json();
      return { ...data.choices[0].message, usage: data.usage };
    },
  };
}
// Prefer native Gemini when its key is set and use the compatible endpoint otherwise.
export async function runtime(env) {
  if (env.GEMINI_API_KEY) return (await import('./gemini.js')).gemini(env);
  return compatible(env);
}
