import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { workersAI } from '../worker.js';

const site = 'https://paroniriaa.github.io';
const base = 'https://loan-proof-api.example.workers.dev/api/';

function fixture() {
  const calls = [],
    pending = [];
  const allow = { limit: async () => ({ success: true }) };
  const env = {
    CF_VERSION_METADATA: { id: 'deploy-1' },
    API_LIMIT: allow,
    REVIEW_LIMIT: allow,
    AI: {
      async run(model, data, options) {
        calls.push({ model, data, signal: options.signal });
        const message =
          data.tool_choice === 'required'
            ? {
                tool_calls: [
                  {
                    id: 'c1',
                    type: 'function',
                    function: {
                      name: 'trace_drawdown',
                      arguments: '{"application_id":"R-629"}',
                    },
                  },
                ],
              }
            : { content: '<think>hidden</think>已复核。', reasoning_content: 'hidden' };
        return { choices: [{ message }], usage: { prompt_tokens: 31, completion_tokens: 8 } };
      },
    },
  };
  async function run(path, body, options = {}) {
    const request = new Request(base + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Origin: site, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      ...options,
    });
    const response = await worker.fetch(request, env, { waitUntil: (p) => pending.push(p) });
    await Promise.all(pending.splice(0));
    return response;
  }
  return { env, calls, run };
}

test('Worker preflight, CORS, health and optional Gemini selection reveal no secrets', async () => {
  const { env, calls, run } = fixture();
  const preflight = await run('review', undefined, { method: 'OPTIONS' });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), site);
  assert.match(preflight.headers.get('Access-Control-Allow-Methods'), /POST/);
  const blocked = await run('review', { actions: [] }, { headers: { Origin: site + '.invalid' } });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.headers.has('Access-Control-Allow-Origin'), false);
  assert.equal((await (await run('health')).json()).provider, 'Workers AI');
  env.GEMINI_API_KEY = 'not-a-real-key';
  env.GEMINI_MODEL = 'test-model';
  assert.deepEqual(await (await run('health')).json(), {
    ok: true,
    provider: 'Gemini',
    model: 'test-model',
  });
  assert.equal((await run('case', { actions: [] })).status, 200);
  assert.equal(calls.length, 0);
});

test('Worker rejects arbitrary data, invalid states and oversized streams before inference', async () => {
  const { run, calls } = fixture();
  for (const body of [
    { actions: [], messages: [] },
    { actions: ['sign'] },
    { actions: ['arbitrary'] },
    { actions: Array(11).fill('reset') },
    null,
  ]) {
    assert.equal((await run('review', body)).status, 400);
  }
  assert.equal(
    (await run('review', { actions: [] }, { headers: { 'Content-Type': 'text/plain' } })).status,
    415,
  );
  assert.equal((await run('review', { actions: [] }, { body: ' '.repeat(1025) })).status, 413);
  assert.equal((await run('review?bypass=1', { actions: [] })).status, 404);
  assert.equal(calls.length, 0);
});

test('Worker compares real agent paths with simulated model and caches only valid versioned results', async (t) => {
  const { run, calls, env } = fixture();
  const entries = new Map();
  const original = Object.getOwnPropertyDescriptor(globalThis, 'caches');
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'caches', original);
    else delete globalThis.caches;
  });
  Object.defineProperty(globalThis, 'caches', {
    configurable: true,
    value: {
      default: {
        async match(key) {
          return entries.get(key.url)?.clone();
        },
        async put(key, value) {
          entries.set(key.url, value);
        },
      },
    },
  });

  const first = await run('review', { actions: [] });
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('X-Run-Cache'), 'miss');
  assert.match(first.headers.get('Access-Control-Expose-Headers'), /X-Run-Cache/);
  assert.equal(first.headers.get('Cache-Control'), 'no-store');
  assert.match([...entries.values()][0].headers.get('Cache-Control'), /max-age=1200/);
  const result = await first.json();
  assert.equal(calls.length, 3);
  assert.equal(calls[0].model, '@cf/zai-org/glm-4.7-flash');
  assert.ok(
    calls.every(
      (c) => c.signal instanceof AbortSignal && c.data.chat_template_kwargs.enable_thinking === false,
    ),
  );
  const offered = calls.find((c) => c.data.tool_choice === 'required').data.tools;
  assert.ok(offered.some((t) => t.function.name === 'trace_drawdown'));
  assert.ok(calls.filter((c) => c.data.tool_choice === 'none').every((c) => !c.data.tools));
  assert.equal(result.direct.calls[0].input, 31);
  assert.equal(result.harness.trace[0].name, 'trace_drawdown');
  assert.equal(result.harness.answer, '已复核。');
  assert.doesNotMatch(JSON.stringify(result), /hidden/);

  const cached = await run('review', { actions: ['reset'] });
  assert.equal(cached.headers.get('X-Run-Cache'), 'hit');
  assert.equal((await cached.json()).runId, result.runId);
  assert.equal(calls.length, 3);
  assert.equal((await run('review', { actions: ['addReceipt'] })).headers.get('X-Run-Cache'), 'miss');
  assert.equal(
    (await run('review', { actions: ['addReceipt', 'trySubmit'] })).headers.get('X-Run-Cache'),
    'hit',
  );
  const withdrawn = ['addReceipt', 'trySubmit', 'addStatement', 'sign', 'withdraw'];
  assert.equal((await run('review', { actions: withdrawn })).headers.get('X-Run-Cache'), 'hit');
  env.CF_VERSION_METADATA.id = 'deploy-2';
  assert.equal((await run('review', { actions: [] })).headers.get('X-Run-Cache'), 'miss');
  assert.equal(entries.size, 3);
  env.AI.run = async () => ({ choices: [] });
  t.mock.method(console, 'warn', () => {});
  assert.equal((await run('review', { actions: ['july'] })).status, 502);
  assert.equal(entries.size, 3);

  env.REVIEW_LIMIT = { limit: async () => ({ success: false }) };
  assert.equal((await run('review', { actions: [] })).headers.get('X-Run-Cache'), 'hit');
  const limited = await run('review', { actions: ['july'] });
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('Retry-After'), '60');
  env.API_LIMIT = env.REVIEW_LIMIT;
  assert.equal((await run('case', { actions: [] })).status, 429);
});

test('Worker AI aborts before inference and never turns a missing tool call into a completed review', async () => {
  let count = 0;
  const provider = workersAI({
    async run() {
      count++;
      return { choices: [{ message: { content: 'text only' } }] };
    },
  });
  await assert.rejects(provider.complete({ signal: AbortSignal.abort() }), { name: 'AbortError' });
  assert.equal(count, 0);
  await assert.rejects(provider.complete({ mode: 'required', tools: [] }), /缺少工具调用/);
});
