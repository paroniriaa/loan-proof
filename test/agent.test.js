// No network, credentials, or model SDK. The fake speaks the provider boundary
// and captures exactly what each side received at the time of each call.
import test from 'node:test';
import assert from 'node:assert/strict';
import { compare, callTool } from '../src/agent.js';
import { handle } from '../src/api.js';
import { ROUTES, resolveCase, fingerprint, inputFor, QUESTION, RULES } from '../src/case.js';
import { audit, transition } from '../src/ledger.js';

function sample(route = 'initial') {
  return resolveCase(ROUTES[route]).state;
}

function tool(id, name, args) {
  return { id, type: 'function', function: { name, arguments: args } };
}
const trace = () => tool('draw', 'trace_drawdown', '{"application_id":"R-629"}');
const read = (id) => tool('doc', 'read_loan_document', { document_id: id });

function fake(overrides = {}) {
  const seen = { direct: [], choose: [], answer: [] };
  return {
    name: 'mock',
    model: 'mock-v1',
    seen,
    async complete({ messages, mode, tools, signal }) {
      assert.ok(signal instanceof AbortSignal);
      const action =
        mode === 'required' ? 'choose' : messages.some((m) => m.role === 'tool') ? 'answer' : 'direct';
      const input = structuredClone({ messages, mode, tools });
      seen[action].push(input);
      if (overrides[action]) return overrides[action](input);
      const usage = { prompt_tokens: 107, completion_tokens: 12 };
      return action === 'choose' ? { tool_calls: [trace()], usage } : { content: '模拟答复', usage };
    },
  };
}

function post(path, body) {
  return new Request('https://test.invalid' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

test('both paths receive exactly the same question, rules, and full versioned extracts', async () => {
  for (const route of Object.keys(ROUTES)) {
    const state = sample(route);
    const provider = fake();
    const result = await compare(provider, state);
    const { direct, choose, answer } = provider.seen;
    assert.deepEqual([direct.length, choose.length, answer.length], [1, 1, 1]);
    const user = direct[0].messages.find((m) => m.role === 'user');
    assert.deepEqual(
      user,
      choose[0].messages.find((m) => m.role === 'user'),
    );
    assert.equal(user.content, inputFor(state));
    for (const part of [
      QUESTION,
      RULES,
      ...state.docs.flatMap((d) => [d.id, d.title, d.locator, d.text]),
    ]) {
      assert.ok(user.content.includes(part));
    }
    assert.equal(result.inputHash, await fingerprint(user.content));
    assert.deepEqual(
      result.documents,
      state.docs.map((d) => d.id),
    );
    assert.equal(result.model, provider.model);
    assert.equal(result.provider, provider.name);
    assert.deepEqual(direct[0].tools, []);
    assert.deepEqual(answer[0].tools, []);
    assert.equal(choose[0].mode, 'required');
    assert.deepEqual(choose[0].tools.map((t) => t.function.name).sort(), [
      'read_loan_document',
      'trace_drawdown',
    ]);
    assert.deepEqual(result.direct.trace, []);
    assert.equal(result.direct.calls.length, 1);
    assert.equal(result.harness.calls.length, 2);
    assert.equal(result.harness.calls[0].input, 107);
    assert.equal(result.harness.calls[0].output, 12);
  }
});

test('waiting, signing and withdrawing affect workflow history without changing identical model input', async () => {
  const receipt = sample('receipt');
  const hash = (state) => fingerprint(inputFor(state));
  assert.equal(await hash(receipt), await hash(transition(receipt, 'trySubmit')));
  assert.equal(await hash(sample('complete')), await hash(sample('signed')));
  assert.equal(await hash(receipt), await hash(sample('withdrawn')));
  assert.notEqual(await hash(sample('july')), await hash(sample('complete')));
  assert.notEqual(await hash(sample('initial')), await hash(receipt));
  assert.ok(!inputFor(sample('withdrawn')).includes('[M08]'));
});

test('provider-selected calls, IDs and arguments reach the tools, and results return to that provider', async () => {
  const state = sample('july');
  const provider = fake({
    choose: () => ({ tool_calls: [read('M05'), trace()] }),
    answer: ({ messages }) => {
      const requests = messages.find((m) => m.role === 'assistant').tool_calls;
      const results = messages.filter((m) => m.role === 'tool');
      assert.deepEqual(
        requests.map((t) => t.id),
        ['doc', 'draw'],
      );
      assert.deepEqual(
        results.map((m) => m.tool_call_id),
        ['doc', 'draw'],
      );
      assert.equal(JSON.parse(requests[0].function.arguments).document_id, 'M05');
      assert.equal(JSON.parse(requests[1].function.arguments).application_id, 'R-629');
      const receipt = JSON.parse(results[0].content);
      const records = JSON.parse(results[1].content);
      assert.deepEqual(
        receipt,
        state.docs.find((d) => d.id === 'M05'),
      );
      assert.match(receipt.text, /还本 500 万元｜利息 30 万元/);
      assert.deepEqual(
        records.matches.map((r) => r.document),
        ['M06', 'M09'],
      );
      assert.match(records.matches[1].text, /T-702.*2026-07-02/);
      return { content: '取得 ' + records.matches.length + ' 条证据。' };
    },
  });
  const { harness } = await compare(provider, state);
  assert.equal(harness.answer, '取得 2 条证据。');
  assert.deepEqual(
    harness.trace.filter((t) => t.source === 'model').map((t) => t.name),
    ['read_loan_document', 'trace_drawdown'],
  );
  assert.deepEqual(harness.trace[0].args, { document_id: 'M05' });
});

test('the model can skip asking for reconciliation, but cannot suppress or falsify the mandatory check', async () => {
  const state = sample('receipt');
  const original = structuredClone(state);
  const provider = fake({
    choose: () => ({ tool_calls: [read('M06')] }),
    direct: () => ({ content: '错误回答，已批准。' }),
    answer: ({ messages }) => {
      assert.match(messages.at(-1).content, /六月完整银行贷款明细/);
      return { content: '错误回答，已批准。' };
    },
  });
  const result = await compare(provider, state);
  assert.equal(result.direct.answer, '错误回答，已批准。');
  assert.equal(result.harness.answer, '错误回答，已批准。');
  const checks = result.harness.trace.filter((t) => t.source === 'policy');
  assert.equal(checks.length, 1);
  assert.equal(checks[0].name, 'reconcile_principal');
  assert.deepEqual(checks[0].result, callTool(state, 'reconcile_principal', {}));
  assert.equal(checks[0].result.covered, false);
  assert.equal(checks[0].result.gap, '0');
  assert.deepEqual(state, original);
  assert.equal(audit(state).canSubmit, false);
  assert.equal(transition(state, 'trySubmit').totalReviews, 0);
});

test('the model cannot impersonate the forced reconciliation step', async () => {
  const provider = fake({
    choose: () => ({ tool_calls: [trace(), tool('recalc', 'reconcile_principal', '{}')] }),
  });
  const result = await compare(provider, sample('complete'));
  const checks = result.harness.trace.filter((t) => t.name === 'reconcile_principal');
  assert.deepEqual(
    checks.map((t) => t.source),
    ['model', 'policy'],
  );
  assert.equal(checks[0].ok, false);
  assert.ok(checks[0].result.error);
  assert.equal(checks[1].ok, true);
  assert.equal(checks[1].result.covered, true);
});

test('only bank settlement dates are presented as settlement dates to the model', () => {
  const result = callTool(sample('july'), 'reconcile_principal', {});
  const opening = result.entries.find((e) => e.doc === 'M03');
  const request = result.entries.find((e) => e.ref === 'R-629');
  const draw = result.entries.find((e) => e.ref === 'T-702');
  assert.deepEqual([opening.dateKind, opening.date], ['基准日', '2026-05-31']);
  assert.deepEqual([request.dateKind, request.date, request.counted], ['申请日', '2026-06-29', false]);
  assert.deepEqual([draw.dateKind, draw.date, draw.counted], ['结算日', '2026-07-02', false]);
});

test('read-only tools reject unavailable documents, unknown operations and out-of-schema parameters', () => {
  const state = sample('withdrawn');
  const original = structuredClone(state);
  for (const [name, args] of [
    ['submit', {}],
    ['sign', {}],
    ['withdraw', {}],
    ['transfer', {}],
    ['read_loan_document', { document_id: 'M08' }], // historical approval still holds it
    ['read_loan_document', { document_id: 'M10' }], // another branch
    ['read_loan_document', { document_id: 'M05', project: 'other' }],
    ['read_loan_document', { document_id: 5 }],
    ['trace_drawdown', { application_id: 'R-' + '0'.repeat(50) }],
    ['trace_drawdown', { application_id: 'T-702' }],
    ['trace_drawdown', {}],
    ['reconcile_principal', { canSubmit: true }],
    ['reconcile_principal', null],
    ['reconcile_principal', []],
  ])
    assert.throws(() => callTool(state, name, args), Error);
  callTool(state, 'read_loan_document', { document_id: 'M05' }).text = 'edited';
  assert.deepEqual(state, original);
});

test('one allowed tool does not mask rejected calls or expose withdrawn data', async () => {
  const provider = fake({
    choose: () => ({
      tool_calls: [
        trace(),
        read('M08'),
        tool('bad', 'sign', '{}'),
        tool('parse', 'trace_drawdown', '{'),
      ],
    }),
  });
  const { harness } = await compare(provider, sample('withdrawn'));
  const calls = harness.trace.filter((t) => t.source === 'model');
  assert.deepEqual(
    calls.map((t) => t.ok),
    [true, false, false, false],
  );
  const responses = provider.seen.answer[0].messages.filter((m) => m.role === 'tool');
  for (const reply of responses.slice(1)) assert.ok(JSON.parse(reply.content).error);
  assert.doesNotMatch(JSON.stringify(responses), /第 2 页 \/ 共 2 页/);
});

test('tool choice is required, bounded, and cannot consist entirely of refused actions', async () => {
  for (const calls of [
    [],
    [read('M08')],
    [tool('bad', 'submit', '{}')],
    [tool('bad', 'reconcile_principal', '{}')],
    Array.from({ length: 5 }, trace),
  ]) {
    const provider = fake({ choose: () => ({ tool_calls: calls }) });
    await assert.rejects(compare(provider, sample()));
    assert.equal(provider.seen.answer.length, 0);
  }
});

test('duplicate model call IDs, including a collision with an assigned ID, are rejected before feedback', async () => {
  for (const ids of [
    ['same', 'same'],
    [undefined, 'loan_0'],
  ]) {
    const calls = [
      { ...trace(), id: ids[0] },
      { ...read('M05'), id: ids[1] },
    ];
    const provider = fake({ choose: () => ({ tool_calls: calls }) });
    await assert.rejects(compare(provider, sample()), /编号重复/);
    assert.equal(provider.seen.answer.length, 0);
  }
});

test('a failed direct answer cancels the other side even when its provider returns a late tool call', async () => {
  const caller = new AbortController();
  const pending = Promise.withResolvers();
  const calls = [];
  let otherSignal;
  const provider = {
    async complete({ mode, signal }) {
      calls.push(mode);
      if (mode === 'required') {
        otherSignal = signal;
        return pending.promise;
      }
      throw Error('direct failed');
    },
  };
  await assert.rejects(compare(provider, sample(), caller.signal), /direct failed/);
  assert.equal(otherSignal.aborted, true);
  assert.equal(caller.signal.aborted, false);
  pending.resolve({ tool_calls: [trace()] });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, ['none', 'required']);
});

test('tool failure cancels a pending direct request and preserves the original failure', async () => {
  const pending = Promise.withResolvers();
  let otherSignal;
  const provider = {
    async complete({ mode, signal }) {
      if (mode === 'required') throw Error('tool selection failed');
      otherSignal = signal;
      return pending.promise;
    },
  };
  await assert.rejects(compare(provider, sample()), /tool selection failed/);
  assert.equal(otherSignal.aborted, true);
  pending.resolve({ content: 'late answer' });
});

test('an immediate direct failure prevents the next call even if both provider promises settle together', async () => {
  for (const direct of [
    () => {
      throw Error('unavailable');
    },
    () => ({ content: '' }),
  ]) {
    const provider = fake({ direct });
    await assert.rejects(compare(provider, sample()));
    assert.equal(provider.seen.answer.length, 0);
  }
});

test('caller cancellation during the last request discards a late provider answer', async () => {
  const caller = new AbortController();
  const provider = fake({
    answer: () => {
      caller.abort();
      return { content: 'too late' };
    },
  });
  await assert.rejects(compare(provider, sample(), caller.signal), { name: 'AbortError' });
});

test('an empty, incomplete or aborted model run cannot become a successful paired comparison', async () => {
  for (const side of ['direct', 'answer']) {
    for (const reply of [{ content: '  ' }, {}, { content: 'unfinished', tool_calls: [trace()] }]) {
      await assert.rejects(compare(fake({ [side]: () => reply }), sample()));
    }
  }
  const provider = fake();
  await assert.rejects(compare(provider, sample(), AbortSignal.abort()), { name: 'AbortError' });
  assert.equal(provider.seen.direct.length + provider.seen.choose.length, 0);
});

test('API accepts only valid action sequences and never prompts a provider on bad input', async () => {
  const provider = fake();
  for (const body of [
    '',
    '{',
    'null',
    {},
    { actions: null },
    { actions: 'sign' },
    { actions: [2] },
    { actions: ['sign'] },
    { actions: ['other'] },
    { actions: Array(11).fill('reset') },
    { actions: [], docs: [] },
    { actions: [], canSubmit: true },
    { prompt: 'hello' },
    ' '.repeat(1025) + '{"actions":[]}',
  ]) {
    assert.equal((await handle(post('/api/review', body), provider)).status, 400);
  }
  assert.equal((await handle(post('/api/other', { actions: [] }), provider)).status, 404);
  const snapshot = await handle(post('/api/case', { actions: ROUTES.withdrawn }), provider);
  assert.equal(snapshot.status, 200);
  assert.equal((await snapshot.json()).result.signed, false);
  assert.deepEqual(provider.seen, { direct: [], choose: [], answer: [] });
});

test('API reports model failure without a fabricated answer and leaves the case independently verifiable', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const provider = fake({
    answer: () => {
      throw Error('private upstream diagnostic');
    },
  });
  const body = { actions: ROUTES.receipt };
  const failure = await handle(post('/api/review', body), provider);
  assert.equal(failure.status, 502);
  const json = await failure.json();
  assert.deepEqual(Object.keys(json), ['error']);
  assert.doesNotMatch(json.error, /private upstream diagnostic/);
  const snapshot = await handle(post('/api/case', body), provider);
  assert.equal((await snapshot.json()).result.canSubmit, false);
  const ok = await handle(post('/api/review', body), fake());
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).inputHash, await fingerprint(inputFor(sample('receipt'))));
});
