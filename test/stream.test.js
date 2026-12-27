import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createLocalServer } from '../server/local.js';
import { handle } from '../src/api.js';
import { ROUTES, resolveCase, fingerprint, inputFor } from '../src/case.js';

// No provider SDK or API key. Each promise is released only after the test
// has observed the preceding event over HTTP or the underlying Web Stream.
function fixture() {
  const direct = Promise.withResolvers();
  const select = Promise.withResolvers();
  const explain = Promise.withResolvers();
  const phases = { direct, select, explain };
  const calls = [];
  const provider = {
    name: 'stub',
    model: 'sample-model',
    complete({ messages, mode, signal }) {
      const phase = mode === 'required' ? 'select' : messages.length > 2 ? 'explain' : 'direct';
      calls.push({ phase, messages: structuredClone(messages), signal });
      return phases[phase].promise;
    },
  };
  return { ...phases, provider, calls };
}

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

function ready() {
  const f = fixture();
  f.direct.resolve({ content: 'direct' });
  f.select.resolve(selection());
  f.explain.resolve({ content: 'explanation' });
  return f;
}

function request(actions, { language = '', signal, endpoint = 'live' } = {}) {
  return new Request('https://test.invalid/api/' + endpoint, {
    method: 'POST',
    body: JSON.stringify({ actions }),
    headers: { 'Content-Type': 'application/json', 'Accept-Language': language },
    signal,
  });
}

async function* events(response) {
  assert.equal(response.status, 200);
  assert.match(response.headers.get('Content-Type'), /^application\/x-ndjson/);
  assert.match(response.headers.get('Cache-Control'), /no-store/);
  let bytes = '';
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    bytes += chunk;
    let end;
    while ((end = bytes.indexOf('\n')) >= 0) {
      yield JSON.parse(bytes.slice(0, end));
      bytes = bytes.slice(end + 1);
    }
  }
  assert.equal(bytes, '', 'every NDJSON event is newline terminated');
}

async function next(reader, type) {
  const event = (await reader.next()).value;
  assert.equal(event?.type, type);
  return event;
}

async function local(t, provider) {
  const server = createLocalServer(provider);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  return 'http://127.0.0.1:' + server.address().port + '/api/live';
}

test(
  'local HTTP flushes parallel dispatch, direct answer, tools and policy before model completion',
  { timeout: 5000 },
  async (t) => {
    const f = fixture();
    const url = await local(t, f.provider);
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept-Language': 'en' },
      body: JSON.stringify({ actions: ROUTES.receipt }),
    });
    assert.equal(response.headers.get('Content-Length'), null);
    const reader = events(response);
    const start = await next(reader, 'start');
    assert.equal(start.model, 'sample-model');
    assert.equal(start.provider, 'stub');
    assert.ok(start.runId);
    assert.equal((await next(reader, 'request')).phase, 'answer');
    assert.equal((await next(reader, 'request')).phase, 'select');
    assert.deepEqual(
      f.calls.map((c) => c.phase),
      ['direct', 'select'],
    );
    assert.match(f.calls[0].messages[0].content, /English/);
    f.direct.resolve({
      content: '<think>PRIVATE</think>Direct answer',
      reasoning_content: 'PRIVATE',
    });
    const direct = await next(reader, 'answer');
    assert.equal(direct.side, 'direct');
    assert.equal(direct.answer, 'Direct answer');
    f.select.resolve(selection());
    const invocation = await next(reader, 'tool-start');
    assert.equal(invocation.source, 'model');
    assert.equal(invocation.name, 'trace_drawdown');
    assert.deepEqual(invocation.args, { application_id: 'R-629' });
    const selected = await next(reader, 'tool-result');
    assert.deepEqual(
      selected.tool.result.matches.map((m) => m.document),
      ['M06', 'M07'],
    );
    const mandatory = await next(reader, 'tool-start');
    assert.equal(mandatory.source, 'policy');
    assert.equal(mandatory.name, 'reconcile_principal');
    const checked = await next(reader, 'tool-result');
    assert.equal(checked.tool.result.gap, '0');
    const gate = await next(reader, 'gate');
    assert.equal(gate.canSubmit, false);
    assert.deepEqual(gate.issues, ['statement']);
    assert.equal((await next(reader, 'request')).phase, 'explain');
    assert.equal(f.calls.length, 3);
    f.explain.resolve({ content: 'Model says approved.' });
    assert.equal((await next(reader, 'answer')).side, 'harness');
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

test(
  'the tool path can finish first, and only the pair closes the stream',
  { timeout: 3000 },
  async () => {
    const f = fixture();
    const reader = events(await handle(request(ROUTES.signed), f.provider));
    await next(reader, 'start');
    await next(reader, 'request');
    await next(reader, 'request');
    f.select.resolve(selection('read_loan_document', { document_id: 'M05' }));
    const invocation = await next(reader, 'tool-start');
    assert.deepEqual(invocation.args, { document_id: 'M05' });
    assert.equal((await next(reader, 'tool-result')).tool.result.id, 'M05');
    await next(reader, 'tool-start');
    await next(reader, 'tool-result');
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

test('each live run has its own ID, real nondecreasing elapsed clock, and a gate equal to the ledger', async () => {
  const ids = new Set();
  for (const actions of [...Object.values(ROUTES), ROUTES.initial]) {
    const f = ready();
    const rows = await Array.fromAsync(events(await handle(request(actions), f.provider)));
    const runId = rows[0].runId;
    assert.ok(!ids.has(runId));
    ids.add(runId);
    let prev = 0;
    for (const row of rows) {
      assert.equal(row.runId, runId);
      assert.ok(Number.isFinite(row.ms) && row.ms >= prev);
      prev = row.ms;
    }
    assert.doesNotMatch(JSON.stringify(rows), /PRIVATE/);
    const { result } = resolveCase(actions);
    const gate = rows.find((r) => r.type === 'gate');
    for (const key of ['canSubmit', 'eligible', 'approvalValid'])
      assert.equal(gate[key], result[key]);
    assert.deepEqual(
      gate.issues,
      result.issues.map((issue) => issue.code),
    );
    assert.equal(rows.at(-1).run.runId, runId);
    assert.equal(f.calls.length, 3);
  }
});

test('only live with exactly en changes both answer instructions, never the material snapshot', async () => {
  const expected = inputFor(resolveCase(ROUTES.july).state);
  for (const options of [
    {},
    { language: 'en' },
    { language: 'en-US' },
    { language: 'en,zh' },
    { language: 'EN' },
    { language: 'en', endpoint: 'review' },
  ]) {
    const f = ready();
    const response = await handle(request(ROUTES.july, options), f.provider);
    const run =
      options.endpoint === 'review'
        ? await response.json()
        : (await Array.fromAsync(events(response))).at(-1).run;
    const english = options.language === 'en' && options.endpoint !== 'review';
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

test('bad requests are rejected before any stream, model call, or tool call', async () => {
  const f = fixture();
  for (const body of [
    { actions: [], prompt: 'x' },
    { actions: ['sign'] },
    { step: 'signed' },
    null,
  ]) {
    const req = new Request('https://test.invalid/api/live', {
      method: 'POST',
      body: JSON.stringify(body),
    });
    const res = await handle(req, f.provider);
    assert.equal(res.status, 400);
    assert.match(res.headers.get('Content-Type'), /application\/json/);
  }
  assert.equal(f.calls.length, 0);
});

test('late provider failure ends in one sanitized error, never a completed pair', async () => {
  const f = fixture();
  const response = await handle(request(ROUTES.receipt), f.provider);
  f.direct.resolve({ content: 'before failure' });
  f.select.resolve(selection());
  const reader = events(response);
  const rows = [];
  for await (const event of reader) {
    rows.push(event);
    if (event.phase === 'explain') f.explain.reject(Error('PRIVATE upstream details'));
  }
  assert.equal(rows.at(-1).type, 'error');
  assert.equal(rows.filter((e) => e.type === 'error').length, 1);
  assert.ok(rows.at(-1).message);
  assert.ok(!rows.some((e) => e.type === 'done'));
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE/);
});

test('rejected tool arguments and private model data never appear in the public stream', async () => {
  const f = fixture();
  const response = await handle(request([]), f.provider);
  f.direct.resolve({ content: '<analysis>PRIVATE</analysis>direct' });
  f.select.resolve(selection('read_loan_document', { document_id: 'M10', thought: 'PRIVATE' }));
  const rows = await Array.fromAsync(events(response));
  assert.equal(rows.find((e) => e.type === 'tool-result').tool.ok, false);
  assert.equal(rows.at(-1).type, 'error');
  assert.ok(!rows.some((e) => ['done', 'gate'].includes(e.type)));
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE/);
});

test(
  'request abort and stream cancel stop both providers, including non-cooperative ones',
  { timeout: 3000 },
  async () => {
    const controller = new AbortController();
    const f = fixture();
    const response = await handle(request([], { signal: controller.signal }), f.provider);
    controller.abort(Error('PRIVATE abort reason'));
    const rows = await Array.fromAsync(events(response));
    assert.deepEqual(
      rows.map((e) => e.type),
      ['start', 'request', 'request', 'error'],
    );
    assert.doesNotMatch(JSON.stringify(rows), /PRIVATE/);
    assert.ok(f.calls.every((c) => c.signal.aborted));
    const next = fixture();
    const abandoned = await handle(request([]), next.provider);
    await abandoned.body.cancel();
    assert.equal(next.calls.length, 2);
    assert.ok(next.calls.every((c) => c.signal.aborted));
  },
);

test(
  'closing the local HTTP connection cancels both in-flight calls',
  { timeout: 5000 },
  async (t) => {
    const f = fixture();
    const url = await local(t, f.provider);
    const controller = new AbortController();
    const response = await fetch(url, {
      method: 'POST',
      body: '{"actions":[]}',
      signal: controller.signal,
    });
    const reader = response.body.getReader();
    await reader.read();
    assert.equal(f.calls.length, 2);
    const aborted = once(f.calls[0].signal, 'abort');
    controller.abort();
    await aborted;
    assert.ok(f.calls.every((c) => c.signal.aborted));
  },
);
