import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { handle } from '../src/api.js';
import { fingerprint, inputFor, resolveCase, ROUTES } from '../src/case.js';
import { readRun, verifyRun } from '../src/live.js';

// Verify against the initial case and match the error code for invalid evidence.
const snapshot = resolveCase([]);
// Match the public verification error without depending on its message.
const invalid = { code: 'invalid' };
// Encode one JSON object per line before splitting the text into UTF-8 chunks.
const utf8 = new TextEncoder();
// Encode fixtures with a newline after every event, including the terminal one.
const encode = (rows) => rows.map((row) => JSON.stringify(row) + '\n').join('');
// Wrap a string or a byte stream in the response type used by the live endpoint.
const response = (body) =>
  new Response(body, { headers: { 'Content-Type': 'application/x-ndjson' } });

// Generate the wire format through the production handler without network access.
// Optionally hold both provider paths open to observe events before either reply.
function live(actions = [], pause) {
  // Send only the action history to the in-process handler.
  const request = new Request('https://example.invalid/api/live', {
    method: 'POST',
    body: JSON.stringify({ actions }),
  });
  return handle(request, {
    name: 'demo',
    model: 'synthetic',
    // Simulate a trace and a document lookup, then distinguish the two answer turns.
    async complete({ mode, messages }) {
      if (pause) await pause;
      if (mode !== 'required')
        return { content: messages.length === 2 ? '直接回答' : '凭证与规则' };
      return {
        tool_calls: [
          {
            id: 't1',
            function: { name: 'trace_drawdown', arguments: '{"application_id":"R-629"}' },
          },
          {
            id: 't2',
            function: { name: 'read_loan_document', arguments: '{"document_id":"M05"}' },
          },
        ],
      };
    },
  });
}

// Parse a valid response into independent event objects for the mutation tests.
async function records() {
  return (await (await live()).text()).trim().split('\n').map(JSON.parse);
}

// A shared recording may serve several routes, but every file must have a matching case.
test('all bundled replays verify, including signed and withdrawn states', async () => {
  // Collect the bundled JSON filenames so stale recordings remain visible after verification.
  const dir = new URL('../public/runs/', import.meta.url);
  // Track unused recordings to catch obsolete files left behind after regeneration.
  const files = new Set((await readdir(dir)).filter((file) => file.endsWith('.json')));
  assert.ok(files.size);
  // Rebuild each route, including sign-off and withdrawal histories.
  for (const actions of Object.values(ROUTES)) {
    // Derive the recording name from the current evidence, independent of workflow history.
    const current = resolveCase(actions);
    // Derive the expected filename from the reconstructed input for this route.
    const file = (await fingerprint(inputFor(current.state))) + '.json';
    // Verify the saved run before removing its filename from the set of unused recordings.
    const run = JSON.parse(await readFile(new URL(file, dir), 'utf8'));
    assert.equal(await verifyRun(run, current), run);
    files.delete(file);
  }
  assert.equal(files.size, 0);
});

// Hold the simulated model open until the stream announces both requests.
test('live events reach the caller before either model completes', { timeout: 3000 }, async () => {
  // Collect events in arrival order while the read is still pending.
  const received = [];
  // Use one promise to delay replies and another to signal receipt of tool selection.
  const wait = Promise.withResolvers();
  // Signal when the two provider requests have started.
  const ready = Promise.withResolvers();
  // Record each event and wake the test once the two request types should be visible.
  const result = readRun(await live([], wait.promise), snapshot, (event) => {
    received.push(event);
    if (event.phase === 'select') ready.resolve();
  });
  await ready.promise;
  assert.deepEqual(
    // Observe the opening sequence before releasing either answer.
    received.map((e) => e.type),
    ['start', 'request', 'request'],
  );
  wait.resolve();
  // After releasing the replies, compare the resolved value with the last event.
  const run = await result;
  assert.deepEqual(received.at(-1).run, run);
  assert.equal(run.harness.trace.length, 3);
});

// Force line endings and Chinese characters to cross chunk boundaries.
test('split UTF-8 bytes, CRLF and a direct answer arriving last preserve every event', async () => {
  // Locate and detach the direct reply so it can arrive just before completion.
  const rows = await records();
  // Find the direct reply independently of the tool events.
  const index = rows.findIndex((row) => row.type === 'answer' && row.side === 'direct');
  // Remove it temporarily so it can be reinserted just before completion.
  const [direct] = rows.splice(index, 1);
  direct.ms = rows.at(-2).ms;
  rows.splice(-1, 0, direct);
  // Encode CRLF-delimited rows and track how many bytes have been sent.
  const bytes = utf8.encode(encode(rows).replaceAll('\n', '\r\n'));
  // Count bytes already delivered across intentionally tiny chunks.
  let offset = 0;
  // Feed the reader chunks too small to contain a complete event.
  const stream = new ReadableStream({
    // Send up to two bytes per pull, including fragments of multibyte characters.
    pull(controller) {
      if (offset === bytes.length) return controller.close();
      controller.enqueue(bytes.subarray(offset, offset + 2));
      offset = Math.min(bytes.length, offset + 2);
    },
  });
  // Capture the decoded events and final run for comparison with the original rows.
  const received = [];
  // Save each callback event for comparison with the verified return value.
  const run = await readRun(response(stream), snapshot, (e) => received.push(e));
  assert.deepEqual(received, rows);
  assert.equal(run.direct.answer, '直接回答');
});

// Damage one part of a valid stream at a time to identify what the reader rejects.
test('truncation, malformed bytes, mixed IDs, order changes and duplicate events fail closed', async () => {
  // Start with a real sequence emitted by the handler.
  const rows = await records();
  // Break framing or event order, including a stream with the decision removed.
  for (const body of [
    '',
    encode(rows.slice(0, -1)),
    encode(rows).slice(0, -1),
    encode(rows) + '{}\n',
    new Uint8Array([0xff, 10]),
    '{"type":\n',
    encode([rows[1], rows[0], ...rows.slice(2)]),
    encode([rows[0], ...rows]),
    // Omit only the decision to isolate the required gate event.
    encode(rows.filter((r) => r.type !== 'gate')),
  ])
    await assert.rejects(readRun(response(body), snapshot), invalid);
  // Vary the run ID, elapsed time, event type or expected phase.
  for (const mutate of [
    (r) => (r[1].runId = 'other'),
    // Reject negative server times even on an otherwise valid record.
    (r) => (r[1].ms = -1),
    // Unknown event types cannot advance the workflow.
    (r) => (r[1].type = 'unknown'),
    // An explanation cannot take the place of tool selection.
    (r) => (r[2].phase = 'explain'),
    // Change tool arguments, decision fields or an answer without updating the final run.
    (r) => (r.find((e) => e.type === 'tool-start').args.application_id = 'R-42'),
    (r) => (r.find((e) => e.type === 'gate').eligible = true),
    // Remove a known blocker while keeping the rest of the gate intact.
    (r) => (r.find((e) => e.type === 'gate').issues = []),
    // Diverge from the answer in the final summary.
    (r) => (r.find((e) => e.type === 'answer').answer = 'different'),
    // Change only the final summary so it disagrees with earlier events.
    (r) => (r.at(-1).run.harness.trace[0].id = 'different'),
    (r) => (r.at(-1).run.provider = 'unrelated'),
  ]) {
    // Clone the sequence to prevent a prior mutation from masking the next failure.
    const copy = structuredClone(rows);
    mutate(copy);
    await assert.rejects(readRun(response(encode(copy)), snapshot), invalid);
  }
});

// Check the saved run independently of the transport that delivered it.
test('live and recorded runs require matching inputs, evidence and policy totals', async () => {
  // Extract the final summary and first try to verify it against a different case.
  const { run } = (await records()).at(-1);
  await assert.rejects(verifyRun(run, resolveCase(ROUTES.receipt)), invalid);
  // Challenge the input fingerprint, document order and tool-free direct path.
  for (const mutate of [
    (r) => (r.inputHash = 'wrong'),
    // Keep the same document IDs but permute their order.
    (r) => r.documents.reverse(),
    // Inject a lookup into the tool-free branch.
    (r) => r.direct.trace.push(r.harness.trace[0]),
    // Alter the tool identity, parameters, quoted evidence or call ID.
    (r) => (r.harness.trace[0].name = 'send_money'),
    (r) => (r.harness.trace[0].args.extra = 'unsupported'),
    // Change the quoted evidence without altering the local source.
    (r) => (r.harness.trace[0].result.matches[0].text = 'forged'),
    // Reuse a call ID to make result matching ambiguous.
    (r) => (r.harness.trace[1].id = 't1'),
    // Drop required steps or reverse the trace to test the ordering rules.
    (r) => r.harness.trace.splice(0, 2),
    (r) => r.harness.trace.pop(),
    // Move the required calculation ahead of the model's lookup.
    (r) => r.harness.trace.reverse(),
    // Tamper with the computed total or one of its contributing entries.
    (r) => (r.harness.trace.at(-1).result.calculated = '3,500'),
    (r) => (r.harness.trace.at(-1).result.entries[0].change = '0'),
  ]) {
    // Verify each change against the original case using a fresh copy.
    const copy = structuredClone(run);
    mutate(copy);
    await assert.rejects(verifyRun(copy, snapshot), invalid);
  }
  // Signing does not change the documents. It does change the live review gate.
  await assert.rejects(readRun(await live(ROUTES.complete), resolveCase(ROUTES.signed)), invalid);
});

// A rejected lookup may be recorded alongside a successful one.
test('a denied lookup is not evidence and cannot replace a successful call', async () => {
  // Convert the second lookup into an accurate refusal for an unavailable document.
  const { run } = (await records()).at(-1);
  // Inspect the failed lookup together with its reproducible error.
  const denied = run.harness.trace[1];
  denied.args.document_id = 'M10';
  denied.ok = false;
  denied.result = { error: '本材料版本没有可读的对应文件' };
  assert.equal(await verifyRun(run, snapshot), run);
  run.harness.trace.shift();
  await assert.rejects(verifyRun(run, snapshot), invalid);
});

// Leave the stream open after the error to observe cancellation by the reader.
test('a model failure reaches the event consumer and cancels any unread body', async () => {
  // Attach a simulated model failure to the same run as the first event.
  const [start] = await records();
  // Attach a terminal failure to the same run as the first event.
  const failure = { type: 'error', ms: start.ms, runId: start.runId, message: 'Please retry.' };
  // Track both the events delivered to the caller and the underlying cancellation.
  const received = [];
  // Observe whether the reader cancels the underlying source on error.
  let cancelled = false;
  // Keep unread content possible even after reporting a terminal error.
  const body = new ReadableStream({
    // Send the start and error together without closing the stream.
    start(controller) {
      controller.enqueue(utf8.encode(encode([start, failure])));
    },
    // Record when the reader releases the unfinished response.
    cancel() {
      cancelled = true;
    },
  });
  await assert.rejects(
    // Observe whether the caller sees the failure before the promise rejects.
    readRun(response(body), snapshot, (e) => received.push(e)),
    { code: 'model' },
  );
  assert.deepEqual(received, [start, failure]);
  assert.equal(cancelled, true);
});

// A provider limit should produce a retryable quota error without upstream details.
test('upstream quota errors are distinct from invalid results and never expose details', async () => {
  // Submit a valid initial case so the failure comes from the simulated provider.
  const req = new Request('https://demo.invalid/api/live', {
    method: 'POST',
    body: '{"actions":[]}',
  });
  // Let the real handler translate a provider error into a stream event.
  const result = await handle(req, {
    name: 'Gemini',
    model: 'gemini-3.5-flash-lite',
    // Include a private diagnostic to detect leakage in the emitted events.
    async complete() {
      throw Object.assign(Error('private provider error'), { status: 429 });
    },
  });
  // Collect the events that reach the consumer before the quota rejection.
  const events = [];
  await assert.rejects(
    // Observe the public quota event before the reader rejects the run.
    readRun(result, snapshot, (e) => events.push(e)),
    { code: 'quota' },
  );
  assert.equal(events.at(-1).type, 'error');
  assert.doesNotMatch(JSON.stringify(events), /private provider error/);
});
