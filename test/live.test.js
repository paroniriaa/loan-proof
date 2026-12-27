import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { handle } from '../src/api.js';
import { fingerprint, inputFor, resolveCase, ROUTES } from '../src/case.js';
import { readRun, verifyRun } from '../src/live.js';

const snapshot = resolveCase([]);
const invalid = { code: 'invalid' };
const utf8 = new TextEncoder();
const encode = (rows) => rows.map((row) => JSON.stringify(row) + '\n').join('');
const response = (body) =>
  new Response(body, { headers: { 'Content-Type': 'application/x-ndjson' } });

// Generate the wire format through the production handler without network access.
function live(actions = [], pause) {
  const request = new Request('https://example.invalid/api/live', {
    method: 'POST',
    body: JSON.stringify({ actions }),
  });
  return handle(request, {
    name: 'demo',
    model: 'synthetic',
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

async function records() {
  return (await (await live()).text()).trim().split('\n').map(JSON.parse);
}

test('all bundled replays verify, including signed and withdrawn states', async () => {
  const dir = new URL('../public/runs/', import.meta.url);
  const files = new Set((await readdir(dir)).filter((file) => file.endsWith('.json')));
  assert.ok(files.size);
  for (const actions of Object.values(ROUTES)) {
    const current = resolveCase(actions);
    const file = (await fingerprint(inputFor(current.state))) + '.json';
    const run = JSON.parse(await readFile(new URL(file, dir), 'utf8'));
    assert.equal(await verifyRun(run, current), run);
    files.delete(file);
  }
  assert.equal(files.size, 0);
});

test('live events reach the caller before either model completes', { timeout: 3000 }, async () => {
  const received = [];
  const wait = Promise.withResolvers();
  const ready = Promise.withResolvers();
  const result = readRun(await live([], wait.promise), snapshot, (event) => {
    received.push(event);
    if (event.phase === 'select') ready.resolve();
  });
  await ready.promise;
  assert.deepEqual(
    received.map((e) => e.type),
    ['start', 'request', 'request'],
  );
  wait.resolve();
  const run = await result;
  assert.deepEqual(received.at(-1).run, run);
  assert.equal(run.harness.trace.length, 3);
});

test('split UTF-8 bytes, CRLF and a direct answer arriving last preserve every event', async () => {
  const rows = await records();
  const index = rows.findIndex((row) => row.type === 'answer' && row.side === 'direct');
  const [direct] = rows.splice(index, 1);
  direct.ms = rows.at(-2).ms;
  rows.splice(-1, 0, direct);
  const bytes = utf8.encode(encode(rows).replaceAll('\n', '\r\n'));
  let offset = 0;
  const stream = new ReadableStream({
    pull(controller) {
      if (offset === bytes.length) return controller.close();
      controller.enqueue(bytes.subarray(offset, offset + 2));
      offset = Math.min(bytes.length, offset + 2);
    },
  });
  const received = [];
  const run = await readRun(response(stream), snapshot, (e) => received.push(e));
  assert.deepEqual(received, rows);
  assert.equal(run.direct.answer, '直接回答');
});

test('truncation, malformed bytes, mixed IDs, order changes and duplicate events fail closed', async () => {
  const rows = await records();
  for (const body of [
    '',
    encode(rows.slice(0, -1)),
    encode(rows).slice(0, -1),
    encode(rows) + '{}\n',
    new Uint8Array([0xff, 10]),
    '{"type":\n',
    encode([rows[1], rows[0], ...rows.slice(2)]),
    encode([rows[0], ...rows]),
    encode(rows.filter((r) => r.type !== 'gate')),
  ])
    await assert.rejects(readRun(response(body), snapshot), invalid);
  for (const mutate of [
    (r) => (r[1].runId = 'other'),
    (r) => (r[1].ms = -1),
    (r) => (r[1].type = 'unknown'),
    (r) => (r[2].phase = 'explain'),
    (r) => (r.find((e) => e.type === 'tool-start').args.application_id = 'R-42'),
    (r) => (r.find((e) => e.type === 'gate').eligible = true),
    (r) => (r.find((e) => e.type === 'gate').issues = []),
    (r) => (r.find((e) => e.type === 'answer').answer = 'different'),
    (r) => (r.at(-1).run.harness.trace[0].id = 'different'),
    (r) => (r.at(-1).run.provider = 'unrelated'),
  ]) {
    const copy = structuredClone(rows);
    mutate(copy);
    await assert.rejects(readRun(response(encode(copy)), snapshot), invalid);
  }
});

test('live and recorded runs require matching inputs, evidence and policy totals', async () => {
  const { run } = (await records()).at(-1);
  await assert.rejects(verifyRun(run, resolveCase(ROUTES.receipt)), invalid);
  for (const mutate of [
    (r) => (r.inputHash = 'wrong'),
    (r) => r.documents.reverse(),
    (r) => r.direct.trace.push(r.harness.trace[0]),
    (r) => (r.harness.trace[0].name = 'send_money'),
    (r) => (r.harness.trace[0].args.extra = 'unsupported'),
    (r) => (r.harness.trace[0].result.matches[0].text = 'forged'),
    (r) => (r.harness.trace[1].id = 't1'),
    (r) => r.harness.trace.splice(0, 2),
    (r) => r.harness.trace.pop(),
    (r) => r.harness.trace.reverse(),
    (r) => (r.harness.trace.at(-1).result.calculated = '3,500'),
    (r) => (r.harness.trace.at(-1).result.entries[0].change = '0'),
  ]) {
    const copy = structuredClone(run);
    mutate(copy);
    await assert.rejects(verifyRun(copy, snapshot), invalid);
  }
  // Signing does not change the documents. It does change the live review gate.
  await assert.rejects(readRun(await live(ROUTES.complete), resolveCase(ROUTES.signed)), invalid);
});

test('a denied lookup is not evidence and cannot replace a successful call', async () => {
  const { run } = (await records()).at(-1);
  const denied = run.harness.trace[1];
  denied.args.document_id = 'M10';
  denied.ok = false;
  denied.result = { error: '本材料版本没有可读的对应文件' };
  assert.equal(await verifyRun(run, snapshot), run);
  run.harness.trace.shift();
  await assert.rejects(verifyRun(run, snapshot), invalid);
});

test('a model failure reaches the event consumer and cancels any unread body', async () => {
  const [start] = await records();
  const failure = { type: 'error', ms: start.ms, runId: start.runId, message: 'Please retry.' };
  const received = [];
  let cancelled = false;
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(utf8.encode(encode([start, failure])));
    },
    cancel() {
      cancelled = true;
    },
  });
  await assert.rejects(
    readRun(response(body), snapshot, (e) => received.push(e)),
    { code: 'model' },
  );
  assert.deepEqual(received, [start, failure]);
  assert.equal(cancelled, true);
});

test('upstream quota errors are distinct from invalid results and never expose details', async () => {
  const req = new Request('https://demo.invalid/api/live', {
    method: 'POST',
    body: '{"actions":[]}',
  });
  const result = await handle(req, {
    name: 'Gemini',
    model: 'gemini-3.5-flash-lite',
    async complete() {
      throw Object.assign(Error('private provider error'), { status: 429 });
    },
  });
  const events = [];
  await assert.rejects(
    readRun(result, snapshot, (e) => events.push(e)),
    { code: 'quota' },
  );
  assert.equal(events.at(-1).type, 'error');
  assert.doesNotMatch(JSON.stringify(events), /private provider error/);
});
