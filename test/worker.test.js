import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { workersAI } from '../worker.js';

const site = 'https://paroniriaa.github.io';
const base = 'https://loan-proof-api.example.workers.dev/api/';
const withModel = (model) => ({
  headers: { Origin: site, 'Content-Type': 'application/json', 'X-Loan-Model': model },
});

function fixture() {
  const calls = [];
  const allow = { limit: async () => ({ success: true }) };
  const env = {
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
    return worker.fetch(request, env);
  }
  return { env, calls, run };
}

test('Worker allows model selection in live preflight only and reports the configured default', async () => {
  const { env, calls, run } = fixture();
  for (const route of ['review', 'live']) {
    const preflight = await run(route, undefined, { method: 'OPTIONS' });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), site);
    assert.match(preflight.headers.get('Access-Control-Allow-Methods'), /POST/);
    assert.match(preflight.headers.get('Access-Control-Allow-Headers'), /Accept-Language/i);
    assert.equal(
      preflight.headers.get('Access-Control-Allow-Headers').includes('X-Loan-Model'),
      route === 'live',
    );
    const blocked = await run(route, { actions: [] }, { headers: { Origin: site + '.invalid' } });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.headers.has('Access-Control-Allow-Origin'), false);
    assert.equal(blocked.headers.get('Cache-Control'), 'no-store');
  }
  const health = async (options) => (await run('health', undefined, options)).json();
  const glm = { ok: true, provider: 'Workers AI', model: '@cf/zai-org/glm-4.7-flash' };
  assert.deepEqual(await health(), glm);
  env.GEMINI_API_KEY = 'not-a-real-key';
  env.GEMINI_MODEL = 'test-model';
  assert.deepEqual(await health(), glm);
  assert.deepEqual(await health(withModel('gemini')), glm);
  env.DEFAULT_PROVIDER = 'Gemini';
  assert.deepEqual(await health(), glm);
  env.DEFAULT_PROVIDER = 'gemini';
  assert.deepEqual(await health(withModel('glm')), {
    ok: true,
    provider: 'Gemini',
    model: 'test-model',
  });
  env.GEMINI_API_KEY = '  ';
  assert.deepEqual(await health(), glm);
  assert.equal((await run('case', { actions: [] })).status, 200);
  assert.equal(calls.length, 0);
});

test('Worker rejects invalid or unavailable live selections before using review quota', async (t) => {
  const { env, run, calls } = fixture();
  const network = t.mock.method(globalThis, 'fetch', async () => assert.fail('unexpected request'));
  const limit = t.mock.fn(async () => ({ success: true }));
  env.REVIEW_LIMIT = { limit };
  for (const model of ['', 'GLM', 'Gemini', 'gemini, glm', 'models/other']) {
    const response = await run('live', { actions: [] }, withModel(model));
    assert.equal(response.status, 400);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), site);
  }
  assert.equal((await run('live', { actions: [], model: 'gemini' })).status, 400);
  for (const key of [undefined, '', '  ']) {
    env.GEMINI_API_KEY = key;
    const unavailable = await run('live', { actions: [] }, withModel('gemini'));
    assert.equal(unavailable.status, 503);
    assert.doesNotMatch(await unavailable.text(), /GEMINI_API_KEY/);
  }
  assert.equal(limit.mock.callCount(), 0);
  assert.equal(calls.length, 0);
  assert.equal(network.mock.callCount(), 0);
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
    assert.equal((await run('live', body)).status, 400);
  }
  assert.equal(
    (await run('review', { actions: [] }, { headers: { 'Content-Type': 'text/plain' } })).status,
    415,
  );
  assert.equal((await run('review', { actions: [] }, { body: ' '.repeat(1025) })).status, 413);
  assert.equal((await run('review?bypass=1', { actions: [] })).status, 404);
  assert.equal(calls.length, 0);
});

test('Worker repeats every review with a fresh run and fresh model calls', async () => {
  const { run, calls, env } = fixture();
  const first = await run('review', { actions: [] });
  assert.equal(first.status, 200);
  assert.equal(first.headers.has('X-Run-Cache'), false);
  assert.equal(first.headers.get('Cache-Control'), 'no-store');
  const result = await first.json();
  assert.equal(calls.length, 3);
  assert.equal(calls[0].model, '@cf/zai-org/glm-4.7-flash');
  assert.ok(
    calls.every(
      (c) =>
        c.signal instanceof AbortSignal && c.data.chat_template_kwargs.enable_thinking === false,
    ),
  );
  const offered = calls.find((c) => c.data.tool_choice === 'required').data.tools;
  assert.ok(offered.some((t) => t.function.name === 'trace_drawdown'));
  assert.ok(calls.filter((c) => c.data.tool_choice === 'none').every((c) => !c.data.tools));
  assert.equal(result.direct.calls[0].input, 31);
  assert.equal(result.harness.trace[0].name, 'trace_drawdown');
  assert.equal(result.harness.answer, '已复核。');
  assert.doesNotMatch(JSON.stringify(result), /hidden/);

  const rerun = await run('review', { actions: [] });
  assert.notEqual((await rerun.json()).runId, result.runId);
  assert.equal(calls.length, 6);
  env.AI.run = async () => ({ choices: [] });
  assert.equal((await run('review', { actions: [] })).status, 502);
});

test('Worker shares a review limit across live and legacy, separate from case reads', async () => {
  const { run, calls, env } = fixture();
  const keys = [];
  env.REVIEW_LIMIT = {
    limit: async ({ key }) => {
      keys.push(key);
      return { success: false };
    },
  };
  for (const route of ['review', 'live']) {
    const limited = await run(
      route,
      { actions: [] },
      {
        headers: {
          'Content-Type': 'application/json',
          Origin: site,
          'CF-Connecting-IP': '192.0.2.7',
        },
      },
    );
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get('Retry-After'), '60');
    assert.match(limited.headers.get('Access-Control-Expose-Headers'), /Retry-After/);
  }
  assert.equal((await run('case', { actions: [] })).status, 200);
  assert.deepEqual(keys, ['192.0.2.7', '192.0.2.7']);
  assert.equal(calls.length, 0);
  env.API_LIMIT = env.REVIEW_LIMIT;
  assert.equal((await run('case', { actions: [] })).status, 429);
});

// Consume complete lines independently of fetch chunk boundaries.
async function* events(response) {
  let partial = '';
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    const lines = (partial + chunk).split('\n');
    partial = lines.pop();
    for (const line of lines) if (line.trim()) yield JSON.parse(line);
  }
  assert.equal(partial, '', 'each NDJSON event ends with a newline');
}

test('Worker keeps GLM as default and permits an explicit live GLM override', async (t) => {
  const { env, run, calls } = fixture();
  const network = t.mock.method(globalThis, 'fetch', async () => assert.fail('unexpected request'));
  env.GEMINI_API_KEY = 'test-only-no-network';
  const payload = { actions: [] };
  const review = await run('review', payload, withModel('gemini'));
  assert.equal((await review.json()).provider, 'Workers AI');
  const first = await Array.fromAsync(events(await run('live', payload)));
  env.DEFAULT_PROVIDER = 'gemini';
  const second = await Array.fromAsync(events(await run('live', payload, withModel('glm'))));
  for (const rows of [first, second]) {
    assert.equal(rows[0].provider, 'Workers AI');
    assert.equal(rows.at(-1).type, 'done');
    assert.equal(rows.at(-1).run.provider, 'Workers AI');
  }
  assert.equal(calls.length, 9);
  assert.ok(calls.every((call) => call.model === '@cf/zai-org/glm-4.7-flash'));
  assert.equal(network.mock.callCount(), 0);
});

test('Worker keeps signed Gemini history private and never switches mid-pair', async (t) => {
  const { env, run, calls } = fixture();
  env.GEMINI_API_KEY = 'test-only-no-network';
  env.GEMINI_MODEL = 'models/test-model';
  const signed = [
    { thought: true, text: 'private summary' },
    {
      functionCall: { id: 'c1', name: 'trace_drawdown', args: { application_id: 'R-629' } },
      thoughtSignature: 'opaque-signed-call',
    },
  ];
  const requests = [];
  let failFollowup = false;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const body = JSON.parse(options.body);
    requests.push({ url, body });
    const followup = body.contents.length > 1;
    if (followup && failFollowup) return new Response('private upstream error', { status: 429 });
    const parts = body.tools
      ? signed
      : [
          { thought: true, text: 'private answer notes' },
          { text: followup ? '复核结果' : '直接结果', thoughtSignature: 'opaque-answer' },
        ];
    return Response.json({
      candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP' }],
    });
  });
  for (const scenario of ['explicit', 'default', 'failed']) {
    requests.length = 0;
    failFollowup = scenario === 'failed';
    env.DEFAULT_PROVIDER = scenario === 'default' ? 'gemini' : 'glm';
    const options = scenario === 'default' ? {} : withModel('gemini');
    const response = await run('live', { actions: ['addReceipt'] }, options);
    assert.equal(response.status, 200);
    const rows = await Array.fromAsync(events(response));
    assert.doesNotMatch(
      JSON.stringify(rows),
      /private|opaque|thoughtSignature|geminiParts|test-only-no-network|x-goog-api-key/,
    );
    assert.equal(rows[0].provider, 'Gemini');
    assert.equal(rows[0].model, 'test-model');
    assert.equal(calls.length, 0);
    assert.equal(requests.length, 3);
    for (const { url } of requests)
      assert.equal(
        url,
        'https://generativelanguage.googleapis.com/v1beta/models/test-model:generateContent',
      );
    const direct = requests.find((r) => !r.body.tools && r.body.contents.length === 1).body;
    const select = requests.find((r) => r.body.tools).body;
    const explain = requests.find((r) => r.body.contents.length > 1).body;
    assert.deepEqual(direct.contents, select.contents);
    assert.equal(direct.tools, undefined);
    assert.equal(select.toolConfig.functionCallingConfig.mode, 'ANY');
    assert.deepEqual(select.tools[0].functionDeclarations.map((fn) => fn.name), [
      'trace_drawdown',
      'read_loan_document',
    ]);
    assert.equal(explain.tools, undefined);
    assert.deepEqual(explain.contents[1], { role: 'model', parts: signed });
    const { functionResponse } = explain.contents[2].parts[0];
    assert.equal(functionResponse.id, 'c1');
    assert.equal(functionResponse.name, 'trace_drawdown');
    assert.equal(functionResponse.response.application, 'R-629');
    assert.ok(functionResponse.response.matches.length);
    if (failFollowup) {
      assert.equal(rows.at(-1).type, 'error');
      assert.ok(rows.every((row) => row.type !== 'done'));
      continue;
    }
    assert.equal(rows.at(-1).type, 'done');
    const result = rows.at(-1).run;
    assert.equal(result.provider, rows[0].provider);
    assert.equal(result.model, rows[0].model);
    assert.equal(result.direct.answer, '直接结果');
    assert.equal(result.harness.answer, '复核结果');
    assert.deepEqual(result.harness.trace.map((tool) => tool.name), [
      'trace_drawdown',
      'reconcile_principal',
    ]);
  }
});

test('Worker streams early and reruns the same live case', { timeout: 5000 }, async () => {
  const { env, run, calls } = fixture();
  const infer = env.AI.run;
  const paused = Promise.withResolvers();
  env.AI.run = async (...args) => {
    await paused.promise;
    return infer(...args);
  };
  const live = (language) =>
    run(
      'live',
      { actions: [] },
      {
        headers: { Origin: site, 'Content-Type': 'application/json', 'Accept-Language': language },
      },
    );
  const first = await live('en');
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('Access-Control-Allow-Origin'), site);
  assert.match(first.headers.get('Content-Type'), /ndjson/);
  assert.match(first.headers.get('Cache-Control'), /no-store/);
  assert.match(first.headers.get('Cache-Control'), /no-transform/);
  assert.equal(first.headers.has('X-Run-Cache'), false);
  const stream = events(first);
  const { value: start } = await stream.next();
  assert.equal(start.type, 'start');
  assert.ok(start.runId);
  assert.equal(calls.length, 0);
  paused.resolve();
  const rest = await Array.fromAsync(stream);
  assert.ok(rest.every((event) => event.runId === start.runId));
  assert.ok(rest.some((e) => e.type === 'tool-result' && e.tool.name === 'trace_drawdown'));
  assert.ok(rest.some((event) => event.type === 'gate' && !event.canSubmit));
  assert.equal(rest.at(-1).type, 'done');
  assert.equal(rest.at(-1).run.runId, start.runId);
  assert.equal(calls.length, 3);
  assert.match(calls[0].data.messages[0].content, /Reply in concise English/);
  assert.doesNotMatch(JSON.stringify(rest), /hidden/);

  const rerun = await Array.fromAsync(events(await live('en')));
  assert.notEqual(rerun[0].runId, start.runId);
  assert.equal(rerun.at(-1).type, 'done');
  assert.equal(calls.length, 6);
  await Array.fromAsync(events(await live('en-US')));
  assert.match(calls[6].data.messages[0].content, /中文纯文本/);
});

async function checkCancellation(byReader) {
  const { env, run } = fixture();
  const started = Promise.withResolvers();
  const stop = new AbortController();
  const signals = [];
  env.AI.run = async (_model, _data, { signal }) => {
    signal.throwIfAborted();
    signals.push(signal);
    started.resolve();
    return new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  };
  const response = await run('live', { actions: [] }, { signal: stop.signal });
  const reader = response.body.getReader();
  assert.equal((await reader.read()).done, false);
  await started.promise;
  if (byReader) await reader.cancel();
  else stop.abort();
  assert.ok(signals.length > 0 && signals.every((s) => s.aborted));
  if (!byReader) await reader.cancel();
}

test('Worker propagates cancellation from request and reader', { timeout: 5000 }, async () => {
  await checkCancellation(false);
  await checkCancellation(true);
});

test('Worker terminates a failed live stream with a public error, never a stale run', async () => {
  const { run, env } = fixture();
  env.AI.run = async () => {
    throw Error('sensitive upstream diagnostic');
  };
  const response = await run('live', { actions: [] });
  const rows = await Array.fromAsync(events(response));
  assert.equal(rows[0].type, 'start');
  assert.equal(rows.at(-1).type, 'error');
  assert.ok(rows.every((row) => row.type !== 'done'));
  assert.doesNotMatch(JSON.stringify(rows), /sensitive upstream diagnostic/);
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
