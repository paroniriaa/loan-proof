import { handle } from './src/api.js';
import { resolveCase } from './src/case.js';
import { gemini } from './server/gemini.js';

const ORIGIN = 'https://paroniriaa.github.io';
const MODEL = '@cf/zai-org/glm-4.7-flash';
const ROUTES = new Map([
  ['/api/health', 'GET'],
  ['/api/case', 'POST'],
  ['/api/review', 'POST'],
  ['/api/live', 'POST'],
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

async function dispatch(request, env) {
  const url = new URL(request.url);
  const method = ROUTES.get(url.pathname);
  if (!method || url.search) return error(404, '不存在的接口');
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
  const ip = request.headers.get('CF-Connecting-IP') || 'anonymous';
  if (!(await env.API_LIMIT.limit({ key: ip })).success) return limited();
  // Resolve once for the direct answer, tool choice and follow-up of this pair.
  const requested = live ? request.headers.get('X-Loan-Model') : null;
  if (requested !== null && requested !== 'glm' && requested !== 'gemini')
    return error(400, '不支持此模型');
  const configured = Boolean(env.GEMINI_API_KEY?.trim());
  if (requested === 'gemini' && !configured) return error(503, '所选模型暂不可用');
  const selected = requested ?? (env.DEFAULT_PROVIDER === 'gemini' && configured ? 'gemini' : 'glm');
  const provider = selected === 'gemini' ? gemini(env) : workersAI(env.AI);
  if (method === 'GET') return handle(request, provider);

  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type') ?? '')) {
    return error(415, '需要 JSON 请求');
  }
  if (Number(request.headers.get('Content-Length')) > MAX_BODY) return error(413, '请求过长');
  let body;
  try {
    body = await readBody(request);
    if (body === null) return error(413, '请求过长');
    const data = JSON.parse(body);
    if (Object.keys(data).length !== 1) throw Error();
    resolveCase(data.actions);
  } catch {
    return error(400, '不接受此操作或材料版本');
  }
  // Both review routes spend model quota on every request, including reruns.
  if (url.pathname !== '/api/case' && !(await env.REVIEW_LIMIT.limit({ key: ip })).success)
    return limited();
  const headers = { 'Content-Type': 'application/json' };
  if (live) {
    headers['Accept-Language'] = request.headers.get('Accept-Language') === 'en' ? 'en' : 'zh';
  }
  const internal = new Request(url.href, { method, body, headers, signal: request.signal });
  return handle(internal, provider);
}

export default {
  async fetch(request, env) {
    // CORS scopes browser access by origin. CLI requests still pass all limits.
    const origin = request.headers.get('Origin');
    let response;
    try {
      response =
        origin !== null && origin !== ORIGIN
          ? error(403, '不支持此来源')
          : await dispatch(request, env);
    } catch {
      response = error(503, '核验服务暂不可用');
    }
    const headers = new Headers(response.headers);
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
