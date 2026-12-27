import { handle } from './src/api.js';
import { resolveCase, fingerprint, inputFor } from './src/case.js';
import { gemini } from './server/gemini.js';

const ORIGIN = 'https://paroniriaa.github.io';
const MODEL = '@cf/zai-org/glm-4.7-flash';
const ROUTES = new Map([
  ['/api/health', 'GET'],
  ['/api/case', 'POST'],
  ['/api/review', 'POST'],
]);
const MAX_BODY = 1024;

// https://developers.cloudflare.com/workers-ai/models/glm-4.7-flash/
// Only expose the assistant's final answer and structured tool calls.
export function workersAI(ai) {
  return {
    model: MODEL,
    name: 'Workers AI',
    async complete({ messages, tools, mode, signal }) {
      signal?.throwIfAborted();
      const calling = mode === 'required';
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
      const choice = result?.choices?.[0];
      const message = choice?.message;
      if (!message || choice.finish_reason === 'length') throw Error('模型答复不完整');
      const reply = { content: '' };
      if (calling) {
        if (!Array.isArray(message.tool_calls) || !message.tool_calls.length)
          throw Error('缺少工具调用');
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
        reply.content = message.content
          .split(/<\/think>/i)
          .at(-1)
          .split(/<think>/i)[0]
          .trim();
      }
      if (result.usage) {
        const { prompt_tokens, completion_tokens } = result.usage;
        reply.usage = { prompt_tokens, completion_tokens };
      }
      return reply;
    },
  };
}

function error(status, message, headers) {
  return Response.json({ error: message }, { status, headers });
}

function limited() {
  return error(429, '请求过于频繁，请一分钟后再试', { 'Retry-After': '60' });
}

// Enforce the byte limit even for streamed requests without Content-Length.
async function readBody(request) {
  const reader = request.body.getReader();
  const bytes = new Uint8Array(MAX_BODY);
  let offset = 0;
  while (true) {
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

async function dispatch(request, env, ctx) {
  const url = new URL(request.url);
  const method = ROUTES.get(url.pathname);
  if (!method || url.search) return error(404, '不存在的接口');
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Methods': method + ', OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '600',
      },
    });
  }
  if (request.method !== method) return error(405, '不支持此方法', { Allow: method + ', OPTIONS' });
  const ip = request.headers.get('CF-Connecting-IP') || 'anonymous';
  if (!(await env.API_LIMIT.limit({ key: ip })).success) return limited();
  const provider = env.GEMINI_API_KEY ? gemini(env) : workersAI(env.AI);
  if (method === 'GET') return handle(request, provider);

  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type') ?? '')) {
    return error(415, '需要 JSON 请求');
  }
  if (Number(request.headers.get('Content-Length')) > MAX_BODY) return error(413, '请求过长');
  let state, body;
  try {
    body = await readBody(request);
    if (body === null) return error(413, '请求过长');
    const data = JSON.parse(body);
    if (Object.keys(data).length !== 1) throw Error();
    ({ state } = resolveCase(data.actions));
  } catch {
    return error(400, '不接受此操作或材料版本');
  }
  const internal = new Request(url.href, { method, body, signal: request.signal });
  if (url.pathname === '/api/case') return handle(internal, provider);

  // Only the public synthetic input is shared. Approval state isn't model
  // input and is always computed separately via /api/case.
  const key = await fingerprint(
    JSON.stringify([env.CF_VERSION_METADATA?.id, provider.name, provider.model, inputFor(state)]),
  );
  const cache = globalThis.caches?.default;
  const cacheKey = new Request(url.origin + '/_reviews/' + key);
  const hit = await cache?.match(cacheKey).catch(() => undefined);
  if (hit?.status === 200) {
    const headers = new Headers(hit.headers);
    headers.set('X-Run-Cache', 'hit');
    return new Response(hit.body, { headers });
  }
  // Only cold reviews spend model quota. This is a per-location guard,
  // not a global usage counter. Keep the account on Workers Free.
  if (!(await env.REVIEW_LIMIT.limit({ key: ip })).success) return limited();
  const result = await handle(internal, provider);
  result.headers.set('X-Run-Cache', 'miss');
  if (result.status === 200 && cache) {
    const copy = result.clone();
    copy.headers.set('Cache-Control', 'public, max-age=1200');
    ctx.waitUntil(cache.put(cacheKey, copy).catch(() => {}));
  }
  return result;
}

export default {
  async fetch(request, env, ctx) {
    // CORS scopes browser access by origin. CLI requests still pass all limits.
    const origin = request.headers.get('Origin');
    if (origin !== null && origin !== ORIGIN) return error(403, '不支持此来源');
    let response;
    try {
      response = await dispatch(request, env, ctx);
    } catch {
      response = error(503, '核验服务暂不可用');
    }
    const headers = new Headers(response.headers);
    headers.set('Cache-Control', 'no-store');
    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set('Vary', 'Origin');
    if (origin === ORIGIN) {
      headers.set('Access-Control-Allow-Origin', origin);
      headers.set('Access-Control-Expose-Headers', 'X-Run-Cache, Retry-After');
    }
    return new Response(response.body, { status: response.status, headers });
  },
};
