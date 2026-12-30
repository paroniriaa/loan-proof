import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createLocalServer } from '../server/local.js';
import { handle } from '../src/api.js';
import { ROUTES, resolveCase, fingerprint, inputFor } from '../src/case.js';

// No provider SDK or API key. Each promise is released only after the test
// has observed the preceding event over HTTP or the underlying Web Stream.
// Give each simulated provider turn a separate release point.
function fixture() {
  // Index the pending direct reply, selection and explanation by the phase that awaits them.
  const direct = Promise.withResolvers();
  // Release the requested tool selection independently of the direct answer.
  const select = Promise.withResolvers();
  // Hold the explanation until the intermediate review gate can be inspected.
  const explain = Promise.withResolvers();
  // Route each provider phase to its own controllable promise.
  const phases = { direct, select, explain };
  // Record each provider request so tests can inspect its input and cancellation signal.
  const calls = [];
  // Simulate model completions without real network calls or credentials.
  const provider = {
    name: 'stub',
    model: 'sample-model',
    // Return the pending result for this turn, even if the caller later cancels.
    complete({ messages, mode, signal }) {
      // Identify tool selection by mode and the later explanation by its added messages.
      const phase = mode === 'required' ? 'select' : messages.length > 2 ? 'explain' : 'direct';
      calls.push({ phase, messages: structuredClone(messages), signal });
      return phases[phase].promise;
    },
  };
  return { ...phases, provider, calls };
}

// Include private provider fields so the public event stream can be checked for leaks.
function selection(name = 'trace_drawdown', args = { application_id: 'R-629' }) {
  return {
    content: 'PRIVATE selection draft',
    reasoning_content: 'PRIVATE explanation',
    geminiParts: [{ thoughtSignature: 'PRIVATE signature' }],
    tool_calls: [
      { id: 'c1', type: 'function', function: { name, arguments: JSON.stringify(args) } },
    ],
  };
}

// Prepare an immediately successful comparison for tests that only need the final sequence.
function ready() {
  // Resolve all three turns on a fresh fixture to keep its request history isolated.
  const f = fixture();
  f.direct.resolve({ content: 'direct' });
  f.select.resolve(selection());
  f.explain.resolve({ content: 'explanation' });
  return f;
}

// Build a request with independent controls for language, cancellation and endpoint.
function request(actions, { language = '', signal, endpoint = 'live' } = {}) {
  return new Request('https://test.invalid/api/' + endpoint, {
    method: 'POST',
    body: JSON.stringify({ actions }),
    headers: { 'Content-Type': 'application/json', 'Accept-Language': language },
    signal,
  });
}

// Read complete NDJSON lines from either a local HTTP response or an in-memory handler.
async function* events(response) {
  assert.equal(response.status, 200);
  assert.match(response.headers.get('Content-Type'), /^application\/x-ndjson/);
  assert.match(response.headers.get('Cache-Control'), /no-store/);
  // Carry the unfinished line into the next decoded chunk.
  let bytes = '';
  // Decode UTF-8 incrementally so split characters survive chunk boundaries.
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    bytes += chunk;
    // Find each newline in the accumulated text, including several in the same chunk.
    let end;
    while ((end = bytes.indexOf('\n')) >= 0) {
      yield JSON.parse(bytes.slice(0, end));
      bytes = bytes.slice(end + 1);
    }
  }
  assert.equal(bytes, '', 'every NDJSON event is newline terminated');
}

// Verify the expected event before allowing the next simulated provider turn.
async function next(reader, type) {
  // Pull only one event so later arrivals cannot hide an ordering mistake.
  const event = (await reader.next()).value;
  assert.equal(event?.type, type);
  return event;
}

// Exercise the actual Node HTTP adapter with a simulated provider.
async function local(t, provider) {
  // Ask the OS for an available loopback port to avoid collisions between tests.
  const server = createLocalServer(provider);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  // Close the listener and any remaining clients even if an assertion fails.
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  return 'http://127.0.0.1:' + server.address().port + '/api/live';
}

// Pause the provider while a real HTTP client checks which events are already readable.
test(
  'local HTTP flushes parallel dispatch, direct answer, tools and policy before model completion',
  { timeout: 5000 },
  // Exercise the streaming path through the Node HTTP adapter.
  async (t) => {
    // Serve the controllable fixture on a temporary local URL.
    const f = fixture();
    // The temporary server is scoped to this test and its provider.
    const url = await local(t, f.provider);
    // Request English output for a case with a zero gap and a missing statement.
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept-Language': 'en' },
      body: JSON.stringify({ actions: ROUTES.receipt }),
    });
    assert.equal(response.headers.get('Content-Length'), null);
    // Keep the start event to match the final run ID after reading the stream.
    const reader = events(response);
    // Use the opening event as the identity reference for subsequent messages.
    const start = await next(reader, 'start');
    assert.equal(start.model, 'sample-model');
    assert.equal(start.provider, 'stub');
    assert.ok(start.runId);
    assert.equal((await next(reader, 'request')).phase, 'answer');
    assert.equal((await next(reader, 'request')).phase, 'select');
    // Check that both initial provider phases started before either was released.
    assert.deepEqual(
      f.calls.map((c) => c.phase),
      ['direct', 'select'],
    );
    assert.match(f.calls[0].messages[0].content, /English/);
    f.direct.resolve({
      content: '<think>PRIVATE</think>Direct answer',
      reasoning_content: 'PRIVATE',
    });
    // Inspect the direct reply after private reasoning has been stripped.
    const direct = await next(reader, 'answer');
    assert.equal(direct.side, 'direct');
    assert.equal(direct.answer, 'Direct answer');
    f.select.resolve(selection());
    // Check the requested application reference before reading the tool result.
    const invocation = await next(reader, 'tool-start');
    assert.equal(invocation.source, 'model');
    assert.equal(invocation.name, 'trace_drawdown');
    assert.deepEqual(invocation.args, { application_id: 'R-629' });
    // Compare the matching document IDs with the application and its settlement receipt.
    const selected = await next(reader, 'tool-result');
    assert.deepEqual(
      // Compare matched source IDs in their original order.
      selected.tool.result.matches.map((m) => m.document),
      ['M06', 'M07'],
    );
    // Distinguish the rule engine's mandatory calculation from the model's lookup.
    const mandatory = await next(reader, 'tool-start');
    assert.equal(mandatory.source, 'policy');
    assert.equal(mandatory.name, 'reconcile_principal');
    // Check the independently calculated gap before the provider explains it.
    const checked = await next(reader, 'tool-result');
    assert.equal(checked.tool.result.gap, '0');
    // A zero gap still leaves the full bank statement outstanding.
    const gate = await next(reader, 'gate');
    assert.equal(gate.canSubmit, false);
    assert.deepEqual(gate.issues, ['statement']);
    assert.equal((await next(reader, 'request')).phase, 'explain');
    assert.equal(f.calls.length, 3);
    f.explain.resolve({ content: 'Model says approved.' });
    assert.equal((await next(reader, 'answer')).side, 'harness');
    // Compare the completed pair with the events already seen over HTTP.
    const { run } = await next(reader, 'done');
    assert.equal(run.runId, start.runId);
    assert.equal(run.direct.answer, direct.answer);
    assert.equal(run.harness.answer, 'Model says approved.');
    assert.deepEqual(run.harness.trace, [selected.tool, checked.tool]);
    assert.equal(run.inputHash, await fingerprint(inputFor(resolveCase(ROUTES.receipt).state)));
    assert.doesNotMatch(JSON.stringify(run), /PRIVATE/);
    assert.equal((await reader.next()).done, true);
  },
);

// Reverse the finish order to check that the stream waits for the direct reply.
test(
  'the tool path can finish first, and only the pair closes the stream',
  { timeout: 3000 },
  // Resolve the harness first and leave the direct request open.
  async () => {
    // Stream an already signed case through the handler with both replies paused.
    const f = fixture();
    // Read the signed case through the shared handler without an HTTP server.
    const reader = events(await handle(request(ROUTES.signed), f.provider));
    await next(reader, 'start');
    await next(reader, 'request');
    await next(reader, 'request');
    f.select.resolve(selection('read_loan_document', { document_id: 'M05' }));
    // Confirm that the selected document ID is preserved in the emitted request.
    const invocation = await next(reader, 'tool-start');
    assert.deepEqual(invocation.args, { document_id: 'M05' });
    assert.equal((await next(reader, 'tool-result')).tool.result.id, 'M05');
    await next(reader, 'tool-start');
    await next(reader, 'tool-result');
    // A valid signature leaves the evidence eligible but prevents another submission.
    const gate = await next(reader, 'gate');
    assert.equal(gate.eligible, true);
    assert.equal(gate.canSubmit, false);
    assert.equal(gate.approvalValid, true);
    await next(reader, 'request');
    f.explain.resolve({ content: '已计算' });
    assert.equal((await next(reader, 'answer')).side, 'harness');
    f.direct.resolve({ content: '已回答' });
    assert.equal((await next(reader, 'answer')).side, 'direct');
    await next(reader, 'done');
    assert.equal((await reader.next()).done, true);
  },
);

// Compare each emitted decision with a separate reconstruction of the case.
test('each live run has its own ID, real nondecreasing elapsed clock, and a gate equal to the ledger', async () => {
  // Remember previous run IDs to detect reuse on a retry.
  const ids = new Set();
  // Repeat the initial case after all the named routes.
  for (const actions of [...Object.values(ROUTES), ROUTES.initial]) {
    // Collect a full event sequence using immediately available provider responses.
    const f = ready();
    // Collect a complete event sequence for this specific action history.
    const rows = await Array.fromAsync(events(await handle(request(actions), f.provider)));
    // Use the first event's ID as the reference for the entire stream.
    const runId = rows[0].runId;
    assert.ok(!ids.has(runId));
    ids.add(runId);
    // Track the last elapsed time without requiring a delay between events.
    let prev = 0;
    // Check every event, including the terminal one, against the same ID and clock.
    for (const row of rows) {
      assert.equal(row.runId, runId);
      assert.ok(Number.isFinite(row.ms) && row.ms >= prev);
      prev = row.ms;
    }
    assert.doesNotMatch(JSON.stringify(rows), /PRIVATE/);
    // Pair the independently audited result with the decision from this stream.
    const { result } = resolveCase(actions);
    // Compare the emitted decision with a fresh local audit of the same case.
    const gate = rows.find((r) => r.type === 'gate');
    // Compare submission, evidence and approval flags separately.
    for (const key of ['canSubmit', 'eligible', 'approvalValid'])
      assert.equal(gate[key], result[key]);
    // The public issue list should contain the ledger's codes in the same order.
    assert.deepEqual(
      gate.issues,
      // Project the local issues to the codes carried by the stream.
      result.issues.map((issue) => issue.code),
    );
    assert.equal(rows.at(-1).run.runId, runId);
    assert.equal(f.calls.length, 3);
  }
});

// Compare the language instructions against a single unchanged set of June evidence.
test('only live with exactly en changes both answer instructions, never the material snapshot', async () => {
  // Keep the unmodified July-branch input as the fingerprint reference.
  const expected = inputFor(resolveCase(ROUTES.july).state);
  // Try exact, regional and mixed language headers on the live and review routes.
  for (const options of [
    {},
    { language: 'en' },
    { language: 'en-US' },
    { language: 'en,zh' },
    { language: 'EN' },
    { language: 'en', endpoint: 'review' },
  ]) {
    // Capture all provider messages for this particular endpoint and language.
    const f = ready();
    // Send the language preference with a fixed cross-period input.
    const response = await handle(request(ROUTES.july, options), f.provider);
    // Read the run from either the single JSON reply or the last NDJSON event.
    const run =
      options.endpoint === 'review'
        ? await response.json()
        : (await Array.fromAsync(events(response))).at(-1).run;
    // Only an exact lowercase English request on the live route changes the instructions.
    const english = options.language === 'en' && options.endpoint !== 'review';
    // Inspect the direct, selection and explanation prompts for the same case text.
    for (const { messages } of f.calls) {
      assert.match(messages[0].content, english ? /English/ : /中文/);
      assert.equal(messages[1].content, f.calls[0].messages[1].content);
      if (english) {
        assert(messages[1].content.startsWith(expected + '\n\nOutput language: English only.'));
      } else assert.equal(messages[1].content, expected);
    }
    assert.match(f.calls[2].messages.at(-1).content, english ? /Answer in English/ : /转述成中文/);
    assert.equal(run.inputHash, await fingerprint(expected));
  }
});

// Invalid action histories should receive ordinary JSON errors before streaming begins.
test('bad requests are rejected before any stream, model call, or tool call', async () => {
  // Share a call log to catch any provider invocation across the invalid inputs.
  const f = fixture();
  // Try extra prompts, premature signing and bodies that supply state instead of actions.
  for (const body of [
    { actions: [], prompt: 'x' },
    { actions: ['sign'] },
    { step: 'signed' },
    null,
  ]) {
    // Submit the raw body without normalizing it through the request helper.
    const req = new Request('https://test.invalid/api/live', {
      method: 'POST',
      body: JSON.stringify(body),
    });
    // Inspect the status and media type returned before any provider turn.
    const res = await handle(req, f.provider);
    assert.equal(res.status, 400);
    assert.match(res.headers.get('Content-Type'), /application\/json/);
  }
  assert.equal(f.calls.length, 0);
});

// Fail only the final explanation after the direct answer has already succeeded.
test('late provider failure ends in one sanitized error, never a completed pair', async () => {
  // Hold the explanation open on a valid receipt case.
  const f = fixture();
  // Begin streaming the receipt case before the explanation fails.
  const response = await handle(request(ROUTES.receipt), f.provider);
  f.direct.resolve({ content: 'before failure' });
  f.select.resolve(selection());
  // Keep every public event so even a transient disclosure is observable.
  const reader = events(response);
  // Keep the entire public sequence for terminal-event and privacy assertions.
  const rows = [];
  // Trigger the failure only once the explanation request reaches the consumer.
  for await (const event of reader) {
    rows.push(event);
    if (event.phase === 'explain') f.explain.reject(Error('PRIVATE upstream details'));
  }
  // Require one terminal error and rule out a completed comparison.
  assert.equal(rows.at(-1).type, 'error');
  assert.equal(rows.filter((e) => e.type === 'error').length, 1);
  assert.ok(rows.at(-1).message);
  // A failed explanation cannot also yield a completed pair.
  assert.ok(!rows.some((e) => e.type === 'done'));
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE/);
});

// Seed both provider paths with private text and deny the only lookup.
test('rejected tool arguments and private model data never appear in the public stream', async () => {
  // Start a case where M10 is unavailable and no alternate evidence is requested.
  const f = fixture();
  // Use the six initial records so the requested M10 is unavailable.
  const response = await handle(request([]), f.provider);
  f.direct.resolve({ content: '<analysis>PRIVATE</analysis>direct' });
  f.select.resolve(selection('read_loan_document', { document_id: 'M10', thought: 'PRIVATE' }));
  // Inspect the refused result and check that no decision or completed run follows.
  const rows = await Array.fromAsync(events(response));
  assert.equal(rows.find((e) => e.type === 'tool-result').tool.ok, false);
  assert.equal(rows.at(-1).type, 'error');
  // With all lookups rejected, neither a decision nor a final summary may appear.
  assert.ok(!rows.some((e) => ['done', 'gate'].includes(e.type)));
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE/);
});

// Test cancellation even when the simulated provider leaves its promises pending.
test(
  'request abort and stream cancel stop both providers, including non-cooperative ones',
  { timeout: 3000 },
  // Exercise both request cancellation and early response disposal.
  async () => {
    // Connect the caller's abort signal to a comparison with both initial requests pending.
    const controller = new AbortController();
    // Keep both provider calls pending while the client aborts.
    const f = fixture();
    // Attach the client's signal to the request handled by the streaming endpoint.
    const response = await handle(request([], { signal: controller.signal }), f.provider);
    controller.abort(Error('PRIVATE abort reason'));
    // Check the emitted sequence after cancellation and look for leaked abort details.
    const rows = await Array.fromAsync(events(response));
    assert.deepEqual(
      // Check the terminal sequence without depending on elapsed milliseconds.
      rows.map((e) => e.type),
      ['start', 'request', 'request', 'error'],
    );
    assert.doesNotMatch(JSON.stringify(rows), /PRIVATE/);
    // Each outstanding provider call must receive the cancellation.
    assert.ok(f.calls.every((c) => c.signal.aborted));
    // Start a separate comparison and abandon its body to test reader-side cancellation.
    const next = fixture();
    // Discard the second response by cancelling its body directly.
    const abandoned = await handle(request([]), next.provider);
    await abandoned.body.cancel();
    assert.equal(next.calls.length, 2);
    // Both pending requests must see cancellation when the client abandons the body.
    assert.ok(next.calls.every((c) => c.signal.aborted));
  },
);

// Check that an actual client disconnect propagates through the Node HTTP adapter.
test(
  'closing the local HTTP connection cancels both in-flight calls',
  { timeout: 5000 },
  // Disconnect only after a real HTTP client has received the first chunk.
  async (t) => {
    // Serve a provider that holds both initial requests open on a temporary port.
    const f = fixture();
    // Use the ephemeral loopback address assigned for this test.
    const url = await local(t, f.provider);
    // Use a client-controlled signal to end the HTTP request after the first bytes arrive.
    const controller = new AbortController();
    // Send an empty action history to begin the initial comparison.
    const response = await fetch(url, {
      method: 'POST',
      body: '{"actions":[]}',
      signal: controller.signal,
    });
    // Wait for a real response chunk before simulating the disconnect.
    const reader = response.body.getReader();
    await reader.read();
    assert.equal(f.calls.length, 2);
    // Subscribe before aborting, then check both provider signals after the first fires.
    const aborted = once(f.calls[0].signal, 'abort');
    controller.abort();
    await aborted;
    // Confirm the disconnect reached the direct and harness branches.
    assert.ok(f.calls.every((c) => c.signal.aborted));
  },
);
