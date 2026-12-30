import { handle } from './src/api.js';
import { resolveCase } from './src/case.js';
import { gemini } from './server/gemini.js';

// Allow the hosted Pages origin without including the project's URL path.
const ORIGIN = 'https://paroniriaa.github.io';
// Use this Workers AI model for every GLM turn in the same comparison.
const MODEL = '@cf/zai-org/glm-4.7-flash';
// Match each public route to the method allowed by both preflight and dispatch.
const ROUTES = new Map([
  ['/api/health', 'GET'],
  ['/api/case', 'POST'],
  ['/api/review', 'POST'],
  ['/api/live', 'POST'],
]);
// Cap action histories by byte count, including requests without a declared length.
const MAX_BODY = 1024;

// https://developers.cloudflare.com/workers-ai/models/glm-4.7-flash/
// Only expose the assistant's final answer and structured tool calls.
// Adapt the Workers AI binding to the same provider interface used by the local server.
export function workersAI(ai) {
  return {
    model: MODEL,
    name: 'Workers AI',
    // Run one GLM turn and return exactly the kind of response the agent requested.
    async complete({ messages, tools, mode, signal }) {
      signal?.throwIfAborted();
      // Only the lookup turn requires a tool call. Both answer turns disable tools.
      const calling = mode === 'required';
      // Run inference with the shared cancellation signal and a bounded output budget.
      const result = await ai.run(
        MODEL,
        {
          messages,
          temperature: 0,
          max_tokens: 512,
          chat_template_kwargs: { enable_thinking: false },
          ...(calling ? { tools, tool_choice: 'required' } : { tool_choice: 'none' }),
        },
        { signal },
      );
      // Inspect the first candidate and reject missing messages or truncated output.
      const choice = result?.choices?.[0];
      // Interpret the first candidate as either a tool selection or a final reply.
      const message = choice?.message;
      if (!message || choice.finish_reason === 'length') throw Error('模型答复不完整');
      // Build a fresh reply so private provider metadata stays out of the comparison.
      const reply = { content: '' };
      if (calling) {
        if (!Array.isArray(message.tool_calls) || !message.tool_calls.length)
          throw Error('缺少工具调用');
        // Keep each call ID and function name, encoding object arguments as JSON strings.
        reply.tool_calls = message.tool_calls.map(({ id, function: fn }) => ({
          id,
          type: 'function',
          function: {
            name: fn.name,
            arguments:
              typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments ?? {}),
          },
        }));
      } else {
        if (typeof message.content !== 'string' || message.tool_calls?.length)
          throw Error('模型答复格式错误');
        // Keep the final text outside the model's thinking tags.
        reply.content = message.content
          .split(/<\/think>/i)
          .at(-1)
          .split(/<think>/i)[0]
          .trim();
      }
      if (result.usage) {
        // Forward just the input and output token counts for the run log.
        const { prompt_tokens, completion_tokens } = result.usage;
        reply.usage = { prompt_tokens, completion_tokens };
      }
      return reply;
    },
  };
}

// Return the same JSON error shape for route, input and availability failures.
function error(status, message, headers) {
  return Response.json({ error: message }, { status, headers });
}

// Tell clients when to retry after either per-IP limit rejects a request.
function limited() {
  return error(429, '请求过于频繁，请一分钟后再试', { 'Retry-After': '60' });
}

// Enforce the byte limit even for streamed requests without Content-Length.
async function readBody(request) {
  // Read incrementally so an oversized request can be cancelled before it finishes.
  const reader = request.body.getReader();
  // Track the occupied portion of a fixed buffer and decode only those bytes.
  const bytes = new Uint8Array(MAX_BODY);
  // The write offset is also the length of the valid UTF-8 input at the end of the stream.
  let offset = 0;
  while (true) {
    // Check each chunk against the remaining capacity before copying it.
    const { done, value } = await reader.read();
    if (done) break;
    if (offset + value.length > MAX_BODY) {
      await reader.cancel();
      return null;
    }
    bytes.set(value, offset);
    offset += value.length;
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, offset));
}

// Validate the hosted request and choose a provider before calling the shared API.
async function dispatch(request, env) {
  // Resolve the expected method by exact path and reject query parameters.
  const url = new URL(request.url);
  // Use the route's registered method for both preflight and request validation.
  const method = ROUTES.get(url.pathname);
  if (!method || url.search) return error(404, '不存在的接口');
  // Only the live route uses the model override and language preference.
  const live = url.pathname === '/api/live';
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Methods': method + ', OPTIONS',
        'Access-Control-Allow-Headers':
          'Content-Type, Accept-Language, Cache-Control, Pragma' + (live ? ', X-Loan-Model' : ''),
        'Access-Control-Max-Age': '0',
      },
    });
  }
  if (request.method !== method) return error(405, '不支持此方法', { Allow: method + ', OPTIONS' });
  // Key both quotas by client IP and share one bucket when that header is missing.
  const ip = request.headers.get('CF-Connecting-IP') || 'anonymous';
  if (!(await env.API_LIMIT.limit({ key: ip })).success) return limited();
  // Resolve once for the direct answer, tool choice and follow-up of this pair.
  // A missing override uses the default. An empty or unknown value is invalid.
  const requested = live ? request.headers.get('X-Loan-Model') : null;
  if (requested !== null && requested !== 'glm' && requested !== 'gemini')
    return error(400, '不支持此模型');
  // An explicit Gemini request needs a nonblank key and cannot fall back to GLM.
  const configured = Boolean(env.GEMINI_API_KEY?.trim());
  if (requested === 'gemini' && !configured) return error(503, '所选模型暂不可用');
  // Apply the configured default only when available and build one adapter for the pair.
  const selected = requested ?? (env.DEFAULT_PROVIDER === 'gemini' && configured ? 'gemini' : 'glm');
  // Bind all three turns to this provider for the lifetime of the comparison.
  const provider = selected === 'gemini' ? gemini(env) : workersAI(env.AI);
  if (method === 'GET') return handle(request, provider);

  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type') ?? '')) {
    return error(415, '需要 JSON 请求');
  }
  if (Number(request.headers.get('Content-Length')) > MAX_BODY) return error(413, '请求过长');
  // Keep the original JSON text to rebuild the request after reading its stream.
  let body;
  try {
    body = await readBody(request);
    if (body === null) return error(413, '请求过长');
    // Replay the submitted actions before charging the stricter comparison quota.
    const data = JSON.parse(body);
    if (Object.keys(data).length !== 1) throw Error();
    resolveCase(data.actions);
  } catch {
    return error(400, '不接受此操作或材料版本');
  }
  // Both review routes spend model quota on every request, including reruns.
  if (url.pathname !== '/api/case' && !(await env.REVIEW_LIMIT.limit({ key: ip })).success)
    return limited();
  // Forward only the content type and the normalized live language preference.
  const headers = { 'Content-Type': 'application/json' };
  if (live) {
    headers['Accept-Language'] = request.headers.get('Accept-Language') === 'en' ? 'en' : 'zh';
  }
  // Attach the original cancellation signal to the validated request.
  const internal = new Request(url.href, { method, body, headers, signal: request.signal });
  return handle(internal, provider);
}

export default {
  // Apply origin checks and response headers consistently to successes and failures.
  async fetch(request, env) {
    // CORS scopes browser access by origin. CLI requests still pass all limits.
    const origin = request.headers.get('Origin');
    // Collect the response here so unexpected failures also get the common headers.
    let response;
    try {
      response =
        origin !== null && origin !== ORIGIN
          ? error(403, '不支持此来源')
          : await dispatch(request, env);
    } catch {
      response = error(503, '核验服务暂不可用');
    }
    // Copy response headers and prevent intermediaries from transforming NDJSON streams.
    const headers = new Headers(response.headers);
    // Disable proxy transformations for the incremental event stream.
    const streaming = headers.get('Content-Type')?.includes('ndjson');
    headers.set('Cache-Control', streaming ? 'no-store, no-transform' : 'no-store');
    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set('Vary', 'Origin');
    if (origin === ORIGIN) {
      headers.set('Access-Control-Allow-Origin', origin);
      headers.set('Access-Control-Expose-Headers', 'Retry-After');
    }
    // Preserve the original stream and its cancel callback. Never clone or drain it.
    return new Response(response.body, { status: response.status, headers });
  },
};
