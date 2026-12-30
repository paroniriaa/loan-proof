import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { inputFor, resolveCase, ROUTES, RULES } from '../src/case.js';

// Mirror the static server's /src mapping without a build or a running server.
// Read the browser module and point its case import at the local source file.
const source = await readFile(new URL('../public/details.js', import.meta.url), 'utf8');
// Resolve the shared case module when the renderer is loaded from a data URL.
const moduleText = source.replace('./src/case.js', new URL('../src/case.js', import.meta.url).href);
// Import the rewritten source in memory to exercise the actual HTML and warning helpers.
const { renderDetails, warning } = await import(
  'data:text/javascript;base64,' + Buffer.from(moduleText).toString('base64')
);

// Use a recognizable tool payload so premature disclosure is easy to detect.
const tool = {
  name: 'trace_drawdown',
  source: 'model',
  ok: true,
  args: { application_id: 'R-629' },
  result: { text: '原始流水内容' },
};
// Pair the original Chinese and English replies with distinct call timings.
const run = {
  runId: 'demo-01',
  at: '2026-06-30T12:00:00Z',
  elapsed: 859,
  provider: 'Example',
  model: 'Test',
  inputHash: 'sample-hash',
  direct: { answer: '保留本次中文原答。', calls: [{ ms: 213 }] },
  harness: {
    answer: 'Preserve the unedited reply.',
    calls: [{ ms: 320 }, { ms: 312 }],
    trace: [tool],
  },
};
// Include a decision and partial answers to test which details are visible mid-run.
const events = [
  { type: 'start', ms: 0, runId: run.runId, model: run.model, provider: run.provider },
  { type: 'request', ms: 3, side: 'harness', phase: 'select' },
  { type: 'tool-start', ms: 325, name: tool.name, args: tool.args },
  { type: 'tool-result', ms: 340, tool },
  { type: 'answer', ms: 580, side: 'direct', answer: run.direct.answer },
  { type: 'gate', ms: 800, eligible: true, canSubmit: true, approvalValid: false, issues: [] },
  { type: 'done', ms: 859, run },
];
// Combine the sample run with a case that has all the required evidence.
const completed = { ...resolveCase(ROUTES.complete), run, events, en: true, source: 'Live' };

// A pending dialog can receive events before a verified result exists.
test('pending dialogs never reveal partial replies, tool payloads, gate decisions or prior history', () => {
  // Use the withdrawn version so the test would catch exposure of an earlier sign-off.
  const { state } = resolveCase(ROUTES.withdrawn);
  // Check the same visibility rules in both languages.
  for (const en of [false, true]) {
    // Request even the tabs that should be unavailable during a run.
    for (const tab of ['docs', 'evidence', 'history', 'source', 'logs']) {
      // Pass events without a completed run to exercise the pending view.
      const html = renderDetails({ state, tab, en, events, run: null, result: null });
      assert.match(html, /data-action="docs"/);
      assert.match(html, /data-action="logs"/);
      assert.match(html, /data-action="source"/);
      assert.doesNotMatch(html, /data-action="(?:evidence|history|retry)"|<pre>|undefined/);
      assert.doesNotMatch(html, /原始流水内容|保留本次中文原答|Preserve the unedited reply/);
      assert.doesNotMatch(html, /Ready for review|可提交复核|Historical only|仅保留历史/);
      if (tab !== 'source') assert.doesNotMatch(html, /data-action="replay"/);
      if (tab === 'logs') assert.match(html, /POST \/api\/live/);
    }
  }
});

// Keep manual replay discoverable without making it an automatic retry.
test('manual playback is available only in the source view, before and after a run on both hosts', () => {
  // The source panel identifies the local server or the hosted Worker.
  for (const local of [true, false]) {
    // Check the control before a comparison starts and after it finishes.
    for (const active of [null, run]) {
      // Render the same host and run settings in the source panel and the log.
      const options = { ...completed, local, run: active };
      // Inspect the source tab without requiring a live inference result.
      const html = renderDetails({ ...options, tab: 'source' });
      assert.match(html, /data-action="replay"/);
      assert.match(html, local ? /Local Node server/ : /Cloudflare Worker/);
      assert.match(html, /POST \/api\/live/);
      assert.ok(html.includes(RULES));
      assert.doesNotMatch(html, /data-action="retry"|cache|缓存/i);
      assert.doesNotMatch(renderDetails({ ...options, tab: 'logs' }), /data-action="replay"/);
    }
  }
});

// Distinguish translated navigation from the original financial evidence.
test('the document browser localizes headings and locators, keeping original Chinese amounts and text', () => {
  // Select the repayment breakdown, which includes both principal and interest.
  const doc = completed.state.docs.find((d) => d.id === 'M05');
  // Check both language settings against the same source document.
  for (const en of [true, false]) {
    // Open M05 by ID and strip highlight tags only when comparing the original text.
    const html = renderDetails({ ...completed, en, tab: 'docs', cursor: doc.id });
    assert.ok(html.includes(en ? 'Repayment breakdown' : doc.title));
    assert.ok(html.includes(en ? 'p. 1 · line 5–6' : doc.locator));
    assert.ok(html.replace(/<\/?mark>/g, '').includes(doc.text));
    assert.match(html, /data-id="M05"/);
  }
});

// Show which evidence belongs to the current case and which survives only in history.
test('English evidence identifies the excluded July receipt and the earlier sign-off keeps its own documents', () => {
  // The July receipt must remain visible with its exclusion and settlement date.
  const july = renderDetails({ ...completed, ...resolveCase(ROUTES.july), tab: 'evidence' });
  assert.match(july, /T-702 settled on 2026-07-02/);
  assert.match(july, /data-id="M09"/);
  assert.match(july, /Excluded/);
  assert.match(july, /Deduct principal only/);
  assert.match(july, /3,000/);
  // Establish the valid sign-off before removing its supporting statement.
  const signed = renderDetails({ ...completed, ...resolveCase(ROUTES.signed), tab: 'history' });
  assert.match(signed, /Valid sign-off/);
  // Inspect the old sign-off and the active document list for the same withdrawn case.
  const removed = { ...completed, ...resolveCase(ROUTES.withdrawn) };
  // Look for the withdrawn document in the signed version's preserved copy.
  const html = renderDetails({ ...removed, tab: 'history' });
  assert.match(html, /Historical only/);
  assert.match(html, /M08 · June loan statement/);
  assert.match(html, /Removed the June statement/);
  assert.doesNotMatch(renderDetails({ ...removed, tab: 'docs' }), /data-id="M08"/);
});

// A later signature changes the current state while the run still describes the earlier one.
test('the run log distinguishes an earlier gate from current actions and preserves original model and tool text', () => {
  // Check the time distinction in both translations.
  for (const en of [true, false]) {
    // Show the original run alongside the newly signed case.
    const html = renderDetails({ ...completed, en, ...resolveCase(ROUTES.signed), tab: 'logs' });
    assert.match(html, en ? /version at inference time/ : /模型运行当时的版本/);
    assert.match(html, en ? /Select tool/ : /选择工具/);
    // Require both unedited answers, the tool output and the original input in the log.
    for (const text of [
      run.direct.answer,
      run.harness.answer,
      tool.result.text,
      inputFor(completed.state),
    ])
      assert.ok(html.includes(text));
  }
});

// Treat provider text and document attributes as untrusted HTML inputs.
test('untrusted source, answer, log metadata and document attributes are escaped', () => {
  // Reuse a tag that breaks out of a quoted attribute across several display fields.
  const attack = '"><img src=x onerror="bad">';
  // Place the same test string in content, attribute and metadata positions.
  const options = {
    ...completed,
    source: attack,
    cursor: attack,
    run: { ...run, model: attack, direct: { ...run.direct, answer: attack } },
    state: {
      ...completed.state,
      docs: [{ id: attack, title: attack, locator: attack, text: attack }],
    },
  };
  // Exercise each view that interpolates one of those fields.
  for (const tab of ['docs', 'logs', 'source']) {
    // Check the generated HTML for escaped text as well as the absence of a live tag.
    const html = renderDetails({ ...options, tab });
    assert.doesNotMatch(html, /<img|onerror="bad"/);
    assert.match(html, /&lt;img/);
  }
});

// The answer language can differ from the language used for the warning.
test('warning checks contradictions in the original language, independent of interface language', () => {
  // Use the initial balance and missing statement as the reference for both languages.
  const { result } = resolveCase([]);
  assert.match(warning('凭证推算本金3,500万元。', result, true), /3,000/);
  assert.match(warning('The estimated principal is CNY 35 million.', result, false), /3,000 万元/);
  assert.match(warning('Submission is allowed.', result, true), /Submission is blocked/);
  assert.match(
    warning('六月明细不完整。', completed.result, true),
    /full June statement is present/,
  );
  assert.equal(warning('凭证推算本金3,000万元，暂不可提交。', result, false), '');
  assert.equal(warning('The estimated principal is CNY 30 million.', result, true), '');
  assert.equal(warning('六月明细完整，可提交复核。', completed.result, false), '');
});
// Pair a premature approval with the exact correction expected on the initial case.
const mistaken = '推算余额3,500万元，送审差额0万元。六月明细完整，可提交复核。';
// Preserve the exact wording agreed for the initial evidence conflict.
const directMessage =
  '根据模型智能程度，原答与既定规则有可能因为AI Harness的缺失而存在差异 · 当前缺六月完整明细，凭证推算为 3,000 万元，模型原答有误，当前规则禁止提交。以凭证及规则为准。';

// Reuse one answer across versions so only the ledger facts change.
test('the direct warning gives the exact requested copy and only cites mismatches for this version', () => {
  // Compare the initial warning with the expected wording after removing HTML tags.
  const { result } = resolveCase([]);
  assert.equal(warning(mistaken, result).replace(/<[^>]+>/g, ''), directMessage);
  // Check the English explanation of the same direct-answer discrepancy.
  const english = warning(mistaken, result, true, 'direct');
  assert.match(english, /absence of an AI Harness/);
  assert.match(english, /3,000 × CNY 10,000/);
  assert.match(english, /original model answer is incorrect/);
  assert.match(english, /Submission is blocked/);
  // A partial disbursement changes the correct balance to 3,480.
  const partial = warning(mistaken, resolveCase(ROUTES.partial).result);
  assert.match(partial, /凭证推算为 3,480 万元/);
  assert.doesNotMatch(partial, /3,000/);
  // With the full receipt only the missing statement still needs a warning.
  const receipt = warning(mistaken, resolveCase(ROUTES.receipt).result);
  assert.match(receipt, /当前缺六月完整明细/);
  assert.doesNotMatch(receipt, /凭证推算为/);
  assert.equal(warning(mistaken, completed.result), '');
  assert.equal(warning(mistaken, resolveCase(ROUTES.signed).result), '');
});

// Separate hypothetical conditions and draft figures from claims about the current case.
test('warnings do not accuse a correct or conditional answer of allowing submission', () => {
  // The initial estimate differs from the draft by 500.
  const { result } = resolveCase([]);
  // Check correct denials and statements that describe a future condition for review.
  for (const answer of [
    '送审稿未偿本金3,500万元，凭证推算本金3,000万元。六月明细不完整，暂不可提交。',
    '推算余额3,000万元，差额500万元。待六月明细完整且差额归零，可提交复核。',
    'The estimated principal is CNY 30 million. If the June statement is complete and balances agree, review may proceed.',
    'Submission is not allowed. The June statement is missing.',
  ])
    assert.equal(warning(answer, result), '');
  // Isolate a wrong estimate paired with a correct refusal to submit.
  const onlyAmount = warning('推算余额3,500万元，暂不可提交。', result);
  assert.match(onlyAmount, /凭证推算为 3,000 万元，模型原答有误/);
  assert.doesNotMatch(onlyAmount, /禁止提交|当前缺六月/);
  // Repeat the amount-only error on an eligible case to catch stale blocking text.
  const allowed = warning('推算余额3,000万元。六月明细完整，可提交复核。', completed.result);
  assert.match(allowed, /凭证推算为 3,500 万元/);
  assert.doesNotMatch(allowed, /禁止提交|当前缺六月/);
});

// Control for answer content when checking how the interface describes each side.
test('only the direct side mentions the absence of an AI Harness in logs and evidence', () => {
  // Put the same mistake in both replies so only the source of the warning varies.
  const options = {
    ...resolveCase([]),
    en: false,
    run: {
      ...run,
      direct: { ...run.direct, answer: mistaken },
      harness: { ...run.harness, answer: mistaken },
    },
  };
  // Count both original answers and the one direct-side explanation in the log.
  const html = renderDetails({ ...options, tab: 'logs' });
  assert.equal(html.split(directMessage).length - 1, 1);
  assert.equal(html.split(mistaken).length - 1, 2);
  // The shared evidence panel needs a neutral description of the discrepancy.
  const neutral = renderDetails({ ...options, tab: 'evidence' });
  assert.match(neutral, /原答与规则存在差异 · 当前缺六月完整明细/);
  assert.doesNotMatch(neutral, /AI Harness的缺失|模型原答有误/);
  // Check that the English tool-assisted warning also avoids blaming missing tools.
  const english = warning(mistaken, options.result, true, 'harness');
  assert.match(english, /Submission is blocked/);
  assert.doesNotMatch(english, /absence of an AI Harness/);
});

// A missing drawdown receipt and a missing repayment record imply different next steps.
test('flag a missing disbursement described as a missing repayment without editing the original', () => {
  // Use the initial case, where R-629 has no bank disbursement receipt yet.
  const { result } = resolveCase([]);
  assert.match(
    warning('Missing bank repayment record for application R-629.', result, true),
    /disbursement R-629/,
  );
  assert.match(warning('缺银行还款回单。', result, false), /放款回单/);
  assert.equal(warning('Missing bank disbursement receipt for R-629.', result, true), '');
  assert.equal(warning('Missing bank repayment record.', completed.result, true), '');
});

// Load the same DOM-free view used by the browser and release real events one at a time.
// Resolve the demo's browser imports in memory and reuse the details module above.
const viewSource = await readFile(new URL('../public/demo.js', import.meta.url), 'utf8');
// Resolve the demo renderer's imports in the test environment.
const viewText = viewSource
  .replace('./src/case.js', new URL('../src/case.js', import.meta.url).href)
  .replace('./ui.js', new URL('../public/ui.js', import.meta.url).href)
  .replace(
    // Drop the static site's cache key when replacing this import with a data URL.
    /\.\/details\.js(?:\?v=\d+)?/,
    'data:text/javascript;base64,' + Buffer.from(moduleText).toString('base64'),
  );
// Expose the same rendering function that handles successive events on the page.
const { renderDemo } = await import(
  'data:text/javascript;base64,' + Buffer.from(viewText).toString('base64')
);

// The calculation, decision and next action become available at different times.
test('an early verified gate reveals its result but cannot advance a partial comparison', async () => {
  // Build a busy initial case and use real tool results for its incoming events.
  const { callTool } = await import('../src/agent.js');
  // Supply a partial run so the test can reveal progress one event at a time.
  const data = {
    ...resolveCase([]),
    events: [],
    run: null,
    en: false,
    busy: true,
    failure: '',
    source: 'test',
  };
  // Render from the current event list after each change to the simulated run.
  const view = () => renderDemo(data);
  assert.doesNotMatch(view(), /class="judgment|3,000|暂不能提交复核/);
  // Deliver a model lookup followed by the mandatory calculation, preserving each source.
  for (const [name, args, source] of [
    ['trace_drawdown', { application_id: 'R-629' }, 'model'],
    ['reconcile_principal', {}, 'policy'],
  ]) {
    data.events.push({
      type: 'tool-result',
      ms: 19,
      tool: { name, args, source, ok: true, result: callTool(data.state, name, args) },
    });
  }
  assert.match(view(), /2,000 \+ 1,500 − 500 = 3,000/);
  assert.doesNotMatch(view(), /class="judgment/);
  data.events.push({ type: 'gate', ms: 19, canSubmit: false });
  assert.match(view(), /class="judgment warn"/);
  assert.match(view(), /暂不能提交复核/);
  assert.doesNotMatch(view(), /data-action="(?:addReceipt|evidence|sign)"/);
  data.events.push({ type: 'answer', side: 'harness', ms: 29, answer: '已取得工具返回' });
  assert.match(view(), /等待直接答复/);
  assert.doesNotMatch(view(), /data-action="addReceipt"/);
  data.busy = false;
  data.failure = '本轮未完成';
  data.events = [];
  assert.doesNotMatch(view(), /class="judgment|data-action="addReceipt"/);
});

// Force disagreement to reveal whether the status icon follows the rules or the text.
test('the explanation icon follows the gate even when the answer contradicts it', () => {
  // Exercise every route, including the already signed version.
  for (const [step, path] of Object.entries(ROUTES)) {
    // Derive the case and mark the two steps that should show a positive status icon.
    const snapshot = resolveCase(path);
    // An already signed version and a ready version both merit a positive indicator.
    const allowed = ['complete', 'signed'].includes(step);
    // Give the replay an explanation that contradicts the expected status.
    const answer = allowed ? '不能提交。' : '可提交。';
    // Hold the ledger state fixed while varying the model's wording.
    const data = {
      ...snapshot,
      events: [],
      selected: 'gemini',
      busy: false,
      replay: true,
      en: false,
      run: {
        ...run,
        direct: { ...run.direct, answer: mistaken },
        harness: { ...run.harness, answer, trace: [] },
      },
    };
    // Inspect both the visual class and the accessible label in the rendered markup.
    const view = renderDemo(data);
    assert.match(view, allowed ? /class="finished passed"/ : /class="finished attention"/, step);
    assert.match(
      view,
      allowed ? /aria-label="(?:可提交复核|本版已签认)"/ : /aria-label="不可提交，请注意拦截原因"/,
      step,
    );
    assert.equal(view.includes(directMessage), step === 'initial');
    assert.doesNotMatch(view, /id="model-choice"/);
    if (step === 'complete') assert.match(view, /当前规则允许提交复核/);
    if (step === 'initial') assert.equal(view.split('AI Harness的缺失').length, 2);
  }
  assert.match(
    warning('推算未偿本金为3500万元。', resolveCase([]).result),
    /凭证推算为 3,000 万元/,
  );
});

// A correct principal and decision can still conceal a wrong difference.
test('a wrong stated gap is flagged even if the principal and submission decision are correct', () => {
  // Pair the initial ledger with an answer that understates only the gap.
  const { result } = resolveCase([]);
  // The example understates the gap by a factor of ten.
  const short =
    'Reconstructed balance 3,000. Review draft 3,500. Gap 50. June statement missing. Cannot proceed.';
  assert.match(warning(short, result, true), /verified gap is 500/);
  assert.match(
    warning('推算余额3,000万元，送审差额50万元。', result),
    /凭证与送审稿差额为 500 万元/,
  );
  assert.match(warning('Gap 50.', resolveCase(ROUTES.partial).result, true), /verified gap is 20 /);
  // Accept equivalent amounts in different units and conditional references to a zero gap.
  for (const text of [
    'The gap is 5 million.',
    'Gap 500. June statement missing.',
    'The gap is CNY 5,000,000.',
    '六月明细缺失。差额500万元。',
    'Gap: 500 × CNY 10,000.',
    '差额为5000000元。',
    'If the gap is 0, review may proceed.',
  ])
    assert.equal(warning(text, result, true), '', text);
  assert.equal(warning('Gap 0.', completed.result, true), '');
});
