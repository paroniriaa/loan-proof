import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { workersAI } from '../worker.js';

// Send requests from the allowed Pages origin to an in-memory Worker endpoint.
const site = 'https://paroniriaa.github.io';
// Build requests against a synthetic URL without contacting a deployed Worker.
const base = 'https://loan-proof-api.example.workers.dev/api/';
// Build the same model selection header sent by the hosted demo.
const withModel = (model) => ({
  headers: { Origin: site, 'Content-Type': 'application/json', 'X-Loan-Model': model },
});

// Exercise the real Worker with local substitutes for Cloudflare bindings.
function fixture() {
  // Track Workers AI calls separately from any intercepted Gemini requests.
  const calls = [];
  // Start with both rate limits open so tests can close either one independently.
  const allow = { limit: async () => ({ success: true }) };
  // Supply the Worker with simulated model and rate-limit bindings.
  const env = {
    API_LIMIT: allow,
    REVIEW_LIMIT: allow,
    AI: {
      // Record model options and the signal before simulating a Workers AI completion.
      async run(model, data, options) {
        calls.push({ model, data, signal: options.signal });
        // Return a lookup for tool selection and a reply with hidden reasoning for answer turns.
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
  // Dispatch requests directly to the Worker without contacting a deployed service.
  async function run(path, body, options = {}) {
    // Default to a Pages-origin JSON POST when a body is supplied, allowing per-test overrides.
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

// Compare the browser's allowed headers with the default model reported by health checks.
test('Worker allows model selection in live preflight only and reports the configured default', async () => {
  // Keep the configuration mutable and watch for unexpected model calls.
  const { env, calls, run } = fixture();
  // Contrast the ordinary review endpoint with the streaming endpoint.
  for (const route of ['review', 'live']) {
    // Check which headers a browser may send after an OPTIONS request.
    const preflight = await run(route, undefined, { method: 'OPTIONS' });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), site);
    assert.match(preflight.headers.get('Access-Control-Allow-Methods'), /POST/);
    assert.match(preflight.headers.get('Access-Control-Allow-Headers'), /Accept-Language/i);
    assert.equal(
      preflight.headers.get('Access-Control-Allow-Headers').includes('X-Loan-Model'),
      route === 'live',
    );
    // A lookalike origin must receive a refusal without cross-origin access.
    const blocked = await run(route, { actions: [] }, { headers: { Origin: site + '.invalid' } });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.headers.has('Access-Control-Allow-Origin'), false);
    assert.equal(blocked.headers.get('Cache-Control'), 'no-store');
  }
  // Compare the health response under different settings with the expected GLM default.
  const health = async (options) => (await run('health', undefined, options)).json();
  // Expect the Workers AI model when no usable Gemini default is configured.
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

// Separate selection errors from requests that reach the review limiter or a model.
test('Worker rejects invalid or unavailable live selections before using review quota', async (t) => {
  // Track the simulated Workers AI calls while changing the Gemini configuration.
  const { env, run, calls } = fixture();
  // Fail the test if any rejected selection attempts an outbound request.
  const network = t.mock.method(globalThis, 'fetch', async () => assert.fail('unexpected request'));
  // Count review quota checks even though this simulated limiter would allow them.
  const limit = t.mock.fn(async () => ({ success: true }));
  env.REVIEW_LIMIT = { limit };
  // Exercise empty, miscapitalized, combined and unsupported model names.
  for (const model of ['', 'GLM', 'Gemini', 'gemini, glm', 'models/other']) {
    // Check that a rejected header still produces an error the allowed site can read.
    const response = await run('live', { actions: [] }, withModel(model));
    assert.equal(response.status, 400);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), site);
  }
  assert.equal((await run('live', { actions: [], model: 'gemini' })).status, 400);
  // Missing, empty and whitespace-only keys should all disable explicit Gemini selection.
  for (const key of [undefined, '', '  ']) {
    env.GEMINI_API_KEY = key;
    // Check the public availability error for any mention of the private setting.
    const unavailable = await run('live', { actions: [] }, withModel('gemini'));
    assert.equal(unavailable.status, 503);
    assert.doesNotMatch(await unavailable.text(), /GEMINI_API_KEY/);
  }
  assert.equal(limit.mock.callCount(), 0);
  assert.equal(calls.length, 0);
  assert.equal(network.mock.callCount(), 0);
});

// Both review entry points must validate the supplied case before using a model.
test('Worker rejects arbitrary data, invalid states and oversized streams before inference', async () => {
  // Reuse a single provider log across all invalid requests.
  const { run, calls } = fixture();
  // Challenge body shape, legal actions and the maximum history length.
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

// Repeating identical input should trigger three new provider turns.
test('Worker repeats every review with a fresh run and fresh model calls', async () => {
  // Keep the first response and its provider calls as the baseline for a retry.
  const { run, calls, env } = fixture();
  // Save the first complete JSON comparison as the baseline for reruns.
  const first = await run('review', { actions: [] });
  assert.equal(first.status, 200);
  assert.equal(first.headers.has('X-Run-Cache'), false);
  assert.equal(first.headers.get('Cache-Control'), 'no-store');
  // Inspect the public result alongside the provider's recorded input and options.
  const result = await first.json();
  assert.equal(calls.length, 3);
  assert.equal(calls[0].model, '@cf/zai-org/glm-4.7-flash');
  // Require cancellation support and disabled thinking on each Workers AI request.
  assert.ok(
    calls.every(
      // Check the cancellation signal and generation settings on every model request.
      (c) =>
        c.signal instanceof AbortSignal && c.data.chat_template_kwargs.enable_thinking === false,
    ),
  );
  // Only the selection turn should advertise the drawdown lookup or any other tool.
  const offered = calls.find((c) => c.data.tool_choice === 'required').data.tools;
  assert.ok(offered.some((t) => t.function.name === 'trace_drawdown'));
  // Ordinary answer turns must have no tool definitions.
  assert.ok(calls.filter((c) => c.data.tool_choice === 'none').every((c) => !c.data.tools));
  assert.equal(result.direct.calls[0].input, 31);
  assert.equal(result.harness.trace[0].name, 'trace_drawdown');
  assert.equal(result.harness.answer, '已复核。');
  assert.doesNotMatch(JSON.stringify(result), /hidden/);

  // Repeat the same request and compare both run identity and cumulative call count.
  const rerun = await run('review', { actions: [] });
  assert.notEqual((await rerun.json()).runId, result.runId);
  assert.equal(calls.length, 6);
  // Simulate an empty provider result to ensure the previous run cannot be reused.
  env.AI.run = async () => ({ choices: [] });
  assert.equal((await run('review', { actions: [] })).status, 502);
});

// Identify which requests consume the same per-address review allowance.
test('Worker shares a review limit across live and legacy, separate from case reads', async () => {
  // Track the limiter keys alongside any provider calls that get through.
  const { run, calls, env } = fixture();
  // Record which IP key reaches the shared review limiter on each endpoint.
  const keys = [];
  env.REVIEW_LIMIT = {
    // Record the address and reject the request before inference.
    limit: async ({ key }) => {
      keys.push(key);
      return { success: false };
    },
  };
  // Send both kinds of review request from the same simulated client.
  for (const route of ['review', 'live']) {
    // Inspect the retry interval and whether browser code can read it.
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
// Yield each decoded event for the streaming assertions below.
async function* events(response) {
  // Preserve the final unterminated fragment between decoded chunks.
  let partial = '';
  // Let the decoder handle UTF-8 characters split across network reads.
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    // Join the saved fragment to this chunk before splitting on newlines.
    const lines = (partial + chunk).split('\n');
    partial = lines.pop();
    // Parse only complete, nonblank event lines.
    for (const line of lines) if (line.trim()) yield JSON.parse(line);
  }
  assert.equal(partial, '', 'each NDJSON event ends with a newline');
}

// Exercise the default model and an explicit override without sending a Gemini request.
test('Worker keeps GLM as default and permits an explicit live GLM override', async (t) => {
  // Change the default between requests while retaining the same call history.
  const { env, run, calls } = fixture();
  // Any use of the external Gemini transport would fail this GLM-only scenario.
  const network = t.mock.method(globalThis, 'fetch', async () => assert.fail('unexpected request'));
  env.GEMINI_API_KEY = 'test-only-no-network';
  // Send a live-only Gemini preference to ordinary review with the initial case.
  const payload = { actions: [] };
  // Confirm that the nonstreaming endpoint ignores the live-only model header.
  const review = await run('review', payload, withModel('gemini'));
  assert.equal((await review.json()).provider, 'Workers AI');
  // Capture the full stream under the original GLM default.
  const first = await Array.fromAsync(events(await run('live', payload)));
  env.DEFAULT_PROVIDER = 'gemini';
  // Explicitly request GLM after switching the configured default to Gemini.
  const second = await Array.fromAsync(events(await run('live', payload, withModel('glm'))));
  // Both streams must use Workers AI from the opening event through completion.
  for (const rows of [first, second]) {
    assert.equal(rows[0].provider, 'Workers AI');
    assert.equal(rows.at(-1).type, 'done');
    assert.equal(rows.at(-1).run.provider, 'Workers AI');
  }
  assert.equal(calls.length, 9);
  // Check the specific model used for every turn across the three comparisons.
  assert.ok(calls.every((call) => call.model === '@cf/zai-org/glm-4.7-flash'));
  assert.equal(network.mock.callCount(), 0);
});

// Track Gemini's signed tool history across success and a failed follow-up.
test('Worker keeps signed Gemini history private and never switches mid-pair', async (t) => {
  // Observe the Workers AI call log to detect any unintended fallback.
  const { env, run, calls } = fixture();
  env.GEMINI_API_KEY = 'test-only-no-network';
  env.GEMINI_MODEL = 'models/test-model';
  // Include a private summary and an opaque signature in the simulated selection.
  const signed = [
    { thought: true, text: 'private summary' },
    {
      functionCall: { id: 'c1', name: 'trace_drawdown', args: { application_id: 'R-629' } },
      thoughtSignature: 'opaque-signed-call',
    },
  ];
  // Capture outgoing requests and control whether the explanation returns a quota error.
  const requests = [];
  // Force a quota error on the explanation turn in the failure scenario.
  let failFollowup = false;
  // Intercept all Gemini traffic so credentials and model behavior remain synthetic.
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    // Retain the parsed request to inspect the exact conversation sent upstream.
    const body = JSON.parse(options.body);
    requests.push({ url, body });
    // Only the explanation turn contains earlier model and tool messages.
    const followup = body.contents.length > 1;
    if (followup && failFollowup) return new Response('private upstream error', { status: 429 });
    // Select signed tool parts or a final reply according to the requested mode.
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
  // Exercise both ways of selecting Gemini and then fail the last turn deliberately.
  for (const scenario of ['explicit', 'default', 'failed']) {
    requests.length = 0;
    failFollowup = scenario === 'failed';
    env.DEFAULT_PROVIDER = scenario === 'default' ? 'gemini' : 'glm';
    // Choose the provider via configuration or header for the same receipt case.
    const options = scenario === 'default' ? {} : withModel('gemini');
    // Keep the receipt case constant across all provider-selection scenarios.
    const response = await run('live', { actions: ['addReceipt'] }, options);
    assert.equal(response.status, 200);
    // Examine every public event for private metadata, including the failure path.
    const rows = await Array.fromAsync(events(response));
    assert.doesNotMatch(
      JSON.stringify(rows),
      /private|opaque|thoughtSignature|geminiParts|test-only-no-network|x-goog-api-key/,
    );
    assert.equal(rows[0].provider, 'Gemini');
    assert.equal(rows[0].model, 'test-model');
    assert.equal(calls.length, 0);
    assert.equal(requests.length, 3);
    // Verify that all three requests use the same configured model endpoint.
    for (const { url } of requests)
      assert.equal(
        url,
        'https://generativelanguage.googleapis.com/v1beta/models/test-model:generateContent',
      );
    // Identify the three turns by tool declarations and history length regardless of arrival order.
    const direct = requests.find((r) => !r.body.tools && r.body.contents.length === 1).body;
    // Identify selection by its native tool declarations.
    const select = requests.find((r) => r.body.tools).body;
    // Only the follow-up includes the earlier model parts and tool results.
    const explain = requests.find((r) => r.body.contents.length > 1).body;
    assert.deepEqual(direct.contents, select.contents);
    assert.equal(direct.tools, undefined);
    assert.equal(select.toolConfig.functionCallingConfig.mode, 'ANY');
    // The model may choose only the two read-only evidence lookups.
    assert.deepEqual(select.tools[0].functionDeclarations.map((fn) => fn.name), [
      'trace_drawdown',
      'read_loan_document',
    ]);
    assert.equal(explain.tools, undefined);
    assert.deepEqual(explain.contents[1], { role: 'model', parts: signed });
    // Match the returned evidence to the signed request by ID, function and application.
    const { functionResponse } = explain.contents[2].parts[0];
    assert.equal(functionResponse.id, 'c1');
    assert.equal(functionResponse.name, 'trace_drawdown');
    assert.equal(functionResponse.response.application, 'R-629');
    assert.ok(functionResponse.response.matches.length);
    if (failFollowup) {
      assert.equal(rows.at(-1).type, 'error');
      // A failed explanation must leave the stream without a completed pair.
      assert.ok(rows.every((row) => row.type !== 'done'));
      continue;
    }
    assert.equal(rows.at(-1).type, 'done');
    // Compare the successful pair with the opening event and the expected answers.
    const result = rows.at(-1).run;
    assert.equal(result.provider, rows[0].provider);
    assert.equal(result.model, rows[0].model);
    assert.equal(result.direct.answer, '直接结果');
    assert.equal(result.harness.answer, '复核结果');
    // Check that the model lookup precedes the mandatory system calculation.
    assert.deepEqual(result.harness.trace.map((tool) => tool.name), [
      'trace_drawdown',
      'reconcile_principal',
    ]);
  }
});

// Stall inference to see which events the Worker can deliver immediately.
test('Worker streams early and reruns the same live case', { timeout: 5000 }, async () => {
  // Retain the simulated binding and its call log before wrapping it in a delay.
  const { env, run, calls } = fixture();
  // Retain the original simulated binding before delaying inference.
  const infer = env.AI.run;
  // Hold back all provider replies until the opening event has been read.
  const paused = Promise.withResolvers();
  // Resume the original simulation with the same inputs after the test releases it.
  env.AI.run = async (...args) => {
    await paused.promise;
    return infer(...args);
  };
  // Repeat the live request with only the language header changed.
  const live = (language) =>
    run(
      'live',
      { actions: [] },
      {
        headers: { Origin: site, 'Content-Type': 'application/json', 'Accept-Language': language },
      },
    );
  // Inspect the streaming headers while the provider remains paused.
  const first = await live('en');
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('Access-Control-Allow-Origin'), site);
  assert.match(first.headers.get('Content-Type'), /ndjson/);
  assert.match(first.headers.get('Cache-Control'), /no-store/);
  assert.match(first.headers.get('Cache-Control'), /no-transform/);
  assert.equal(first.headers.has('X-Run-Cache'), false);
  // Read just the opening event and retain its ID before allowing provider work.
  const stream = events(first);
  // Read the first event while the simulated inference remains pending.
  const { value: start } = await stream.next();
  assert.equal(start.type, 'start');
  assert.ok(start.runId);
  assert.equal(calls.length, 0);
  paused.resolve();
  // Check the remaining events for a shared ID, a lookup result and a blocked decision.
  const rest = await Array.fromAsync(stream);
  assert.ok(rest.every((event) => event.runId === start.runId));
  // Confirm that a successful lookup made it into the streamed trace.
  assert.ok(rest.some((e) => e.type === 'tool-result' && e.tool.name === 'trace_drawdown'));
  // Check that the lookup alone could not unblock this case.
  assert.ok(rest.some((event) => event.type === 'gate' && !event.canSubmit));
  assert.equal(rest.at(-1).type, 'done');
  assert.equal(rest.at(-1).run.runId, start.runId);
  assert.equal(calls.length, 3);
  assert.match(calls[0].data.messages[0].content, /Reply in concise English/);
  assert.doesNotMatch(JSON.stringify(rest), /hidden/);

  // Retry identical English input to check that the Worker starts a new comparison.
  const rerun = await Array.fromAsync(events(await live('en')));
  assert.notEqual(rerun[0].runId, start.runId);
  assert.equal(rerun.at(-1).type, 'done');
  assert.equal(calls.length, 6);
  await Array.fromAsync(events(await live('en-US')));
  assert.match(calls[6].data.messages[0].content, /中文纯文本/);
});

// Exercise request abort and response cancellation against the same pending inference.
async function checkCancellation(byReader) {
  // Wait until the simulated binding starts before cancelling the request.
  const { env, run } = fixture();
  // Wait for actual entry into the binding before testing cancellation.
  const started = Promise.withResolvers();
  // Keep the caller's controller separate from the signals received by the model.
  const stop = new AbortController();
  // Track every signal passed to a running model call.
  const signals = [];
  // Record every in-flight signal and leave each provider call pending until cancellation.
  env.AI.run = async (_model, _data, { signal }) => {
    signal.throwIfAborted();
    signals.push(signal);
    started.resolve();
    // Reject the pending promise with the original abort reason when its signal fires.
    return new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  };
  // Retain both the request controller and stream reader as possible cancellation sources.
  const response = await run('live', { actions: [] }, { signal: stop.signal });
  // Exercise cancellation from the consumer's end of the stream.
  const reader = response.body.getReader();
  assert.equal((await reader.read()).done, false);
  await started.promise;
  if (byReader) await reader.cancel();
  else stop.abort();
  // Check all requests that actually reached the binding.
  assert.ok(signals.length > 0 && signals.every((s) => s.aborted));
  if (!byReader) await reader.cancel();
}

// Each cancellation path gets an independent Worker environment and client.
test('Worker propagates cancellation from request and reader', { timeout: 5000 }, async () => {
  await checkCancellation(false);
  await checkCancellation(true);
});

// Inspect the full response when inference fails after streaming has begun.
test('Worker terminates a failed live stream with a public error, never a stale run', async () => {
  // Replace the simulated binding with one that throws a recognizable private diagnostic.
  const { run, env } = fixture();
  env.AI.run = async () => {
    throw Error('sensitive upstream diagnostic');
  };
  // Collect every event to check how the Worker reports the failure.
  const response = await run('live', { actions: [] });
  // Inspect the public events for a single failure without a stale result.
  const rows = await Array.fromAsync(events(response));
  assert.equal(rows[0].type, 'start');
  assert.equal(rows.at(-1).type, 'error');
  // A failure at any point must prevent a completed run from appearing.
  assert.ok(rows.every((row) => row.type !== 'done'));
  assert.doesNotMatch(JSON.stringify(rows), /sensitive upstream diagnostic/);
});

// Distinguish cancellation before dispatch from an unusable provider response.
test('Worker AI aborts before inference and never turns a missing tool call into a completed review', async () => {
  // Count calls to the binding behind the actual Workers AI adapter.
  let count = 0;
  // Exercise the real adapter with a simulated binding that cannot select tools.
  const provider = workersAI({
    // Return plain text even when the caller requires a structured tool selection.
    async run() {
      count++;
      return { choices: [{ message: { content: 'text only' } }] };
    },
  });
  await assert.rejects(provider.complete({ signal: AbortSignal.abort() }), { name: 'AbortError' });
  assert.equal(count, 0);
  await assert.rejects(provider.complete({ mode: 'required', tools: [] }), /缺少工具调用/);
});
