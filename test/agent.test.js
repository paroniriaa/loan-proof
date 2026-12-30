// No network, credentials, or model SDK. The fake speaks the provider boundary
// and captures exactly what each side received at the time of each call.
import test from 'node:test';
import assert from 'node:assert/strict';
import { compare, callTool } from '../src/agent.js';
import { handle } from '../src/api.js';
import { ROUTES, resolveCase, fingerprint, inputFor, QUESTION, RULES } from '../src/case.js';
import { audit, transition } from '../src/ledger.js';

// Rebuild the requested document set by replaying the same actions as the API.
function sample(route = 'initial') {
  return resolveCase(ROUTES[route]).state;
}

// Match the function-call envelope that the provider returns to the agent.
function tool(id, name, args) {
  return { id, type: 'function', function: { name, arguments: args } };
}
// Give the two lookups distinct IDs and exercise both string and object arguments.
const trace = () => tool('draw', 'trace_drawdown', '{"application_id":"R-629"}');
// Exercise the object-argument form by requesting a particular document.
const read = (id) => tool('doc', 'read_loan_document', { document_id: id });

// Let each test override just the provider turn it needs to control.
function fake(overrides = {}) {
  // Keep separate request histories for the two initial calls and the follow-up.
  const seen = { direct: [], choose: [], answer: [] };
  return {
    name: 'mock',
    model: 'mock-v1',
    seen,
    // Route each call using the tool mode and the conversation so far.
    async complete({ messages, mode, tools, signal }) {
      assert.ok(signal instanceof AbortSignal);
      // A tool reply in the history distinguishes the explanation from a direct answer.
      const action =
        mode === 'required' ? 'choose' : messages.some((m) => m.role === 'tool') ? 'answer' : 'direct';
      // Snapshot the request before the agent appends later messages.
      const input = structuredClone({ messages, mode, tools });
      seen[action].push(input);
      if (overrides[action]) return overrides[action](input);
      // Fixed token counts make the public usage totals easy to check.
      const usage = { prompt_tokens: 107, completion_tokens: 12 };
      return action === 'choose' ? { tool_calls: [trace()], usage } : { content: '模拟答复', usage };
    },
  };
}

// Build an in-memory POST that also accepts deliberately malformed JSON.
function post(path, body) {
  return new Request('https://test.invalid' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

// Hold the evidence constant while varying the tools available to each side.
test('both paths receive exactly the same question, rules, and full versioned extracts', async () => {
  // Check the pairing on every route, including branches that share documents.
  for (const route of Object.keys(ROUTES)) {
    // Rebuild the case and give each route a fresh recording provider.
    const state = sample(route);
    // Capture both branches through the same simulated provider.
    const provider = fake();
    // Compare the public result with the three requests the provider actually received.
    const result = await compare(provider, state);
    // Inspect each turn separately to check which one had tools available.
    const { direct, choose, answer } = provider.seen;
    assert.deepEqual([direct.length, choose.length, answer.length], [1, 1, 1]);
    // Compare the user messages separately from the side-specific system instructions.
    const user = direct[0].messages.find((m) => m.role === 'user');
    assert.deepEqual(
      user,
      // Look up the evidence-bearing user turn independently of the branch-specific instructions.
      choose[0].messages.find((m) => m.role === 'user'),
    );
    assert.equal(user.content, inputFor(state));
    // Require every extract to carry its identifier, title, locator and full source text.
    for (const part of [
      QUESTION,
      RULES,
      // Check every source field that contributes to the common prompt.
      ...state.docs.flatMap((d) => [d.id, d.title, d.locator, d.text]),
    ]) {
      assert.ok(user.content.includes(part));
    }
    assert.equal(result.inputHash, await fingerprint(user.content));
    // Preserve the input order in the public document list.
    assert.deepEqual(
      result.documents,
      // Compare IDs in input order so the recording identifies the same document set.
      state.docs.map((d) => d.id),
    );
    assert.equal(result.model, provider.model);
    assert.equal(result.provider, provider.name);
    assert.deepEqual(direct[0].tools, []);
    assert.deepEqual(answer[0].tools, []);
    assert.equal(choose[0].mode, 'required');
    // Compare the tool names as a set, independent of declaration order.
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

// Separate changes in workflow history from changes in the model's evidence.
test('waiting, signing and withdrawing affect workflow history without changing identical model input', async () => {
  // Use the receipt version as a baseline and hash only the text sent as case input.
  const receipt = sample('receipt');
  // Derive the recording key from exactly what the model sees.
  const hash = (state) => fingerprint(inputFor(state));
  assert.equal(await hash(receipt), await hash(transition(receipt, 'trySubmit')));
  assert.equal(await hash(sample('complete')), await hash(sample('signed')));
  assert.equal(await hash(receipt), await hash(sample('withdrawn')));
  assert.notEqual(await hash(sample('july')), await hash(sample('complete')));
  assert.notEqual(await hash(sample('initial')), await hash(receipt));
  assert.ok(!inputFor(sample('withdrawn')).includes('[M08]'));
});

// Follow a repayment lookup and a drawdown search through the same conversation.
test('provider-selected calls, IDs and arguments reach the tools, and results return to that provider', async () => {
  // In the July branch, ask for M05 first and then trace the June application.
  const state = sample('july');
  // Ask for two different lookups in one turn to check result pairing.
  const provider = fake({
    choose: () => ({ tool_calls: [read('M05'), trace()] }),
    // Inspect the evidence at the point where the provider would write its explanation.
    answer: ({ messages }) => {
      // Match the assistant's call IDs to the corresponding tool replies in order.
      const requests = messages.find((m) => m.role === 'assistant').tool_calls;
      // Retain only the tool replies delivered to the explanation turn.
      const results = messages.filter((m) => m.role === 'tool');
      assert.deepEqual(
        // Read the IDs assigned when the two tools were requested.
        requests.map((t) => t.id),
        ['doc', 'draw'],
      );
      assert.deepEqual(
        // Require each returned message to reference the corresponding request.
        results.map((m) => m.tool_call_id),
        ['doc', 'draw'],
      );
      assert.equal(JSON.parse(requests[0].function.arguments).document_id, 'M05');
      assert.equal(JSON.parse(requests[1].function.arguments).application_id, 'R-629');
      // Decode both replies and check the original M05 text and the matching document IDs.
      const receipt = JSON.parse(results[0].content);
      // Decode the second reply independently of the document lookup.
      const records = JSON.parse(results[1].content);
      assert.deepEqual(
        receipt,
        // Compare the lookup against the original payment breakdown.
        state.docs.find((d) => d.id === 'M05'),
      );
      assert.match(receipt.text, /还本 500 万元｜利息 30 万元/);
      assert.deepEqual(
        // Check that both the application and the later settlement appear in the trace.
        records.matches.map((r) => r.document),
        ['M06', 'M09'],
      );
      assert.match(records.matches[1].text, /T-702.*2026-07-02/);
      return { content: '取得 ' + records.matches.length + ' 条证据。' };
    },
  });
  // Keep only model requests when comparing the public trace with the provider's choices.
  const { harness } = await compare(provider, state);
  assert.equal(harness.answer, '取得 2 条证据。');
  assert.deepEqual(
    // Inspect only model-selected lookups, excluding the policy entry.
    harness.trace.filter((t) => t.source === 'model').map((t) => t.name),
    ['read_loan_document', 'trace_drawdown'],
  );
  assert.deepEqual(harness.trace[0].args, { document_id: 'M05' });
});

// A zero gap still requires a complete June statement before review.
test('the model can skip asking for reconciliation, but cannot suppress or falsify the mandatory check', async () => {
  // Save a copy of the balanced but incomplete case to detect any state changes.
  const state = sample('receipt');
  // Save the original state to detect a model-induced workflow change.
  const original = structuredClone(state);
  // Restrict the model to the application form and force an incorrect direct approval.
  const provider = fake({
    choose: () => ({ tool_calls: [read('M06')] }),
    // Deliberately give the direct path a false approval as a control.
    direct: () => ({ content: '错误回答，已批准。' }),
    // Confirm the warning reached the model even when its final answer ignores it.
    answer: ({ messages }) => {
      assert.match(messages.at(-1).content, /六月完整银行贷款明细/);
      return { content: '错误回答，已批准。' };
    },
  });
  // Keep both wrong answers visible so the test can check the decision independently.
  const result = await compare(provider, state);
  assert.equal(result.direct.answer, '错误回答，已批准。');
  assert.equal(result.harness.answer, '错误回答，已批准。');
  // Isolate the rule engine's calculation and compare it with a fresh tool invocation.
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

// A successful lookup lets the run continue after an unauthorized calculation request.
test('the model cannot impersonate the forced reconciliation step', async () => {
  // Request the internal calculation alongside a permitted drawdown trace.
  const provider = fake({
    choose: () => ({ tool_calls: [trace(), tool('recalc', 'reconcile_principal', '{}')] }),
  });
  // Separate the two calls by their source even though they share a function name.
  const result = await compare(provider, sample('complete'));
  // Include both the rejected request and the application-owned check.
  const checks = result.harness.trace.filter((t) => t.name === 'reconcile_principal');
  assert.deepEqual(
    // Distinguish the rejected model attempt from the authorized policy calculation.
    checks.map((t) => t.source),
    ['model', 'policy'],
  );
  assert.equal(checks[0].ok, false);
  assert.ok(checks[0].result.error);
  assert.equal(checks[1].ok, true);
  assert.equal(checks[1].result.covered, true);
});

// The June application and July settlement belong to different accounting periods.
test('only bank settlement dates are presented as settlement dates to the model', () => {
  // Run the actual reconciliation on the cross-period case.
  const result = callTool(sample('july'), 'reconcile_principal', {});
  // Locate the opening balance, application and bank movement by their own identifiers.
  const opening = result.entries.find((e) => e.doc === 'M03');
  // Locate the June application in the evidence trail.
  const request = result.entries.find((e) => e.ref === 'R-629');
  // The related draw settled too late to increase June principal.
  const draw = result.entries.find((e) => e.ref === 'T-702');
  assert.deepEqual([opening.dateKind, opening.date], ['基准日', '2026-05-31']);
  assert.deepEqual([request.dateKind, request.date, request.counted], ['申请日', '2026-06-29', false]);
  assert.deepEqual([draw.dateKind, draw.date, draw.counted], ['结算日', '2026-07-02', false]);
});

// Keep an archived statement out of the active set of readable documents.
test('read-only tools reject unavailable documents, unknown operations and out-of-schema parameters', () => {
  // Save the withdrawn case to detect mutations through a returned document.
  const state = sample('withdrawn');
  // Compare the state before and after denied operations for unintended writes.
  const original = structuredClone(state);
  // Each invalid operation or argument set must fail at the tool boundary.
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
    // Every forbidden operation must fail before returning evidence.
    assert.throws(() => callTool(state, name, args), Error);
  callTool(state, 'read_loan_document', { document_id: 'M05' }).text = 'edited';
  assert.deepEqual(state, original);
});

// A mixed batch should return one result per call without revealing the old statement.
test('one allowed tool does not mask rejected calls or expose withdrawn data', async () => {
  // Pair a valid lookup with a removed document, a write attempt and broken JSON.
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
  // Read success flags in request order, excluding the mandatory policy calculation.
  const { harness } = await compare(provider, sample('withdrawn'));
  // Separate model attempts from the mandatory calculation.
  const calls = harness.trace.filter((t) => t.source === 'model');
  assert.deepEqual(
    // Keep denied attempts visible even when another lookup succeeds.
    calls.map((t) => t.ok),
    [true, false, false, false],
  );
  // Inspect the tool messages fed back to the provider before it explains the result.
  const responses = provider.seen.answer[0].messages.filter((m) => m.role === 'tool');
  // Every reply after the first must carry an error instead of document text.
  for (const reply of responses.slice(1)) assert.ok(JSON.parse(reply.content).error);
  assert.doesNotMatch(JSON.stringify(responses), /第 2 页 \/ 共 2 页/);
});

// Stop before the explanation turn when the selection cannot support a comparison.
test('tool choice is required, bounded, and cannot consist entirely of refused actions', async () => {
  // Cover empty, wholly denied and oversized batches.
  for (const calls of [
    [],
    [read('M08')],
    [tool('bad', 'submit', '{}')],
    [tool('bad', 'reconcile_principal', '{}')],
    Array.from({ length: 5 }, trace),
  ]) {
    // Inject the whole batch in one selection turn and count follow-up calls.
    const provider = fake({ choose: () => ({ tool_calls: calls }) });
    await assert.rejects(compare(provider, sample()));
    assert.equal(provider.seen.answer.length, 0);
  }
});

// Ambiguous IDs would make it impossible to pair results with their requests.
test('duplicate model call IDs, including a collision with an assigned ID, are rejected before feedback', async () => {
  // Try both an explicit duplicate and a collision with a generated fallback ID.
  for (const ids of [
    ['same', 'same'],
    [undefined, 'loan_0'],
  ]) {
    // Assign the candidate IDs to different lookups and return them together.
    const calls = [
      { ...trace(), id: ids[0] },
      { ...read('M05'), id: ids[1] },
    ];
    // Return both colliding IDs in the same selection response.
    const provider = fake({ choose: () => ({ tool_calls: calls }) });
    await assert.rejects(compare(provider, sample()), /编号重复/);
    assert.equal(provider.seen.answer.length, 0);
  }
});

// Delay tool selection until the direct side has already failed.
test('a failed direct answer cancels the other side even when its provider returns a late tool call', async () => {
  // Separate the caller's cancellation signal from the delayed selection result.
  const caller = new AbortController();
  // Release the delayed selection only after the caller sees the direct failure.
  const pending = Promise.withResolvers();
  // Record each mode and retain the sibling signal to check cancellation later.
  const calls = [];
  // Inspect whether the harness cancelled its internal selection signal.
  let otherSignal;
  // Use a provider that can still deliver a result after cancellation.
  const provider = {
    // Hold selection open while the direct call throws the original error.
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
  // Give the late result one event-loop turn to trigger any unintended follow-up.
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, ['none', 'required']);
});

// Reverse the failure order to exercise cancellation in the other direction.
test('tool failure cancels a pending direct request and preserves the original failure', async () => {
  // Hold the direct reply and save its signal for inspection after the failure.
  const pending = Promise.withResolvers();
  // Capture the direct branch's signal before selection fails.
  let otherSignal;
  // Simulate a provider that cannot select a tool.
  const provider = {
    // Reject selection immediately while the direct side awaits its pending result.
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

// Drive both initial calls in the same turn to expose a race before explanation.
test('an immediate direct failure prevents the next call even if both provider promises settle together', async () => {
  // Try both a thrown error and a reply with no usable text.
  for (const direct of [
    // Fail inside the provider before any direct content is returned.
    () => {
      throw Error('unavailable');
    },
    // Return normally and let validation reject the empty answer.
    () => ({ content: '' }),
  ]) {
    // Leave selection successful so any extra provider call would be observable.
    const provider = fake({ direct });
    await assert.rejects(compare(provider, sample()));
    assert.equal(provider.seen.answer.length, 0);
  }
});

// Cancel at the last possible moment before the provider hands back an answer.
test('caller cancellation during the last request discards a late provider answer', async () => {
  // Give the simulated provider access to the caller's cancellation signal.
  const caller = new AbortController();
  // Force cancellation during the final explanation turn.
  const provider = fake({
    // Abort first, then return a value that the comparison must discard.
    answer: () => {
      caller.abort();
      return { content: 'too late' };
    },
  });
  await assert.rejects(compare(provider, sample(), caller.signal), { name: 'AbortError' });
});

// Neither side may end a comparison with unfinished work.
test('an empty, incomplete or aborted model run cannot become a successful paired comparison', async () => {
  // Exercise each final answer independently while the other path succeeds.
  for (const side of ['direct', 'answer']) {
    // Inject whitespace, missing text or another tool request into the selected turn.
    for (const reply of [{ content: '  ' }, {}, { content: 'unfinished', tool_calls: [trace()] }]) {
      await assert.rejects(compare(fake({ [side]: () => reply }), sample()));
    }
  }
  // A fresh call history shows whether an already-aborted request reached either path.
  const provider = fake();
  await assert.rejects(compare(provider, sample(), AbortSignal.abort()), { name: 'AbortError' });
  assert.equal(provider.seen.direct.length + provider.seen.choose.length, 0);
});

// Verify request validation before any provider work begins.
test('API accepts only valid action sequences and never prompts a provider on bad input', async () => {
  // Share a call log across rejected requests and a valid case-only read.
  const provider = fake();
  // Try malformed bodies, invalid histories, extra fields and an oversized request.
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
  // A valid read should reconstruct the withdrawn state without invoking a model.
  const snapshot = await handle(post('/api/case', { actions: ROUTES.withdrawn }), provider);
  assert.equal(snapshot.status, 200);
  assert.equal((await snapshot.json()).result.signed, false);
  assert.deepEqual(provider.seen, { direct: [], choose: [], answer: [] });
});

// Check the public error and the independently available case after a failed run.
test('API reports model failure without a fabricated answer and leaves the case independently verifiable', async (t) => {
  // Silence the expected warning for this test only.
  t.mock.method(console, 'warn', () => {});
  // Fail the final turn after both paths have started.
  const provider = fake({
    // Give the upstream exception a recognizable message to detect accidental disclosure.
    answer: () => {
      throw Error('private upstream diagnostic');
    },
  });
  // Run the receipt case against the failing provider and retain its HTTP response.
  const body = { actions: ROUTES.receipt };
  // Inspect the HTTP failure independently of the subsequent case recheck.
  const failure = await handle(post('/api/review', body), provider);
  assert.equal(failure.status, 502);
  // Check that the error body contains neither a partial answer nor private details.
  const json = await failure.json();
  assert.deepEqual(Object.keys(json), ['error']);
  assert.doesNotMatch(json.error, /private upstream diagnostic/);
  // Read the same case directly to check that the submission block survived.
  const snapshot = await handle(post('/api/case', body), provider);
  assert.equal((await snapshot.json()).result.canSubmit, false);
  // Retry with a healthy provider and verify the original input fingerprint.
  const ok = await handle(post('/api/review', body), fake());
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).inputHash, await fingerprint(inputFor(sample('receipt'))));
});
