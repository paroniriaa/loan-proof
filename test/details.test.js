import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { inputFor, resolveCase, ROUTES, RULES } from '../src/case.js';

// Mirror the static server's /src mapping without a build or a running server.
const source = await readFile(new URL('../public/details.js', import.meta.url), 'utf8');
const moduleText = source.replace('./src/case.js', new URL('../src/case.js', import.meta.url).href);
const { renderDetails, warning } = await import(
  'data:text/javascript;base64,' + Buffer.from(moduleText).toString('base64')
);

const tool = {
  name: 'trace_drawdown',
  source: 'model',
  ok: true,
  args: { application_id: 'R-629' },
  result: { text: '原始流水内容' },
};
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
const events = [
  { type: 'start', ms: 0, runId: run.runId, model: run.model, provider: run.provider },
  { type: 'request', ms: 3, side: 'harness', phase: 'select' },
  { type: 'tool-start', ms: 325, name: tool.name, args: tool.args },
  { type: 'tool-result', ms: 340, tool },
  { type: 'answer', ms: 580, side: 'direct', answer: run.direct.answer },
  { type: 'gate', ms: 800, eligible: true, canSubmit: true, approvalValid: false, issues: [] },
  { type: 'done', ms: 859, run },
];
const completed = { ...resolveCase(ROUTES.complete), run, events, en: true, source: 'Live' };

test('pending dialogs never reveal partial replies, tool payloads, gate decisions or prior history', () => {
  const { state } = resolveCase(ROUTES.withdrawn);
  for (const en of [false, true]) {
    for (const tab of ['docs', 'evidence', 'history', 'source', 'logs']) {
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

test('manual playback is available only in the source view, before and after a run on both hosts', () => {
  for (const local of [true, false]) {
    for (const active of [null, run]) {
      const options = { ...completed, local, run: active };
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

test('the document browser localizes headings and locators, keeping original Chinese amounts and text', () => {
  const doc = completed.state.docs.find((d) => d.id === 'M05');
  for (const en of [true, false]) {
    const html = renderDetails({ ...completed, en, tab: 'docs', cursor: doc.id });
    assert.ok(html.includes(en ? 'Repayment breakdown' : doc.title));
    assert.ok(html.includes(en ? 'p. 1 · line 5–6' : doc.locator));
    assert.ok(html.replace(/<\/?mark>/g, '').includes(doc.text));
    assert.match(html, /data-id="M05"/);
  }
});

test('English evidence identifies the excluded July receipt and the earlier sign-off keeps its own documents', () => {
  const july = renderDetails({ ...completed, ...resolveCase(ROUTES.july), tab: 'evidence' });
  assert.match(july, /T-702 settled on 2026-07-02/);
  assert.match(july, /data-id="M09"/);
  assert.match(july, /Excluded/);
  assert.match(july, /Deduct principal only/);
  assert.match(july, /3,000/);
  const signed = renderDetails({ ...completed, ...resolveCase(ROUTES.signed), tab: 'history' });
  assert.match(signed, /Valid sign-off/);
  const removed = { ...completed, ...resolveCase(ROUTES.withdrawn) };
  const html = renderDetails({ ...removed, tab: 'history' });
  assert.match(html, /Historical only/);
  assert.match(html, /M08 · June loan statement/);
  assert.match(html, /Removed the June statement/);
  assert.doesNotMatch(renderDetails({ ...removed, tab: 'docs' }), /data-id="M08"/);
});

test('the run log distinguishes an earlier gate from current actions and preserves original model and tool text', () => {
  for (const en of [true, false]) {
    const html = renderDetails({ ...completed, en, ...resolveCase(ROUTES.signed), tab: 'logs' });
    assert.match(html, en ? /version at inference time/ : /模型运行当时的版本/);
    assert.match(html, en ? /Select tool/ : /选择工具/);
    for (const text of [
      run.direct.answer,
      run.harness.answer,
      tool.result.text,
      inputFor(completed.state),
    ])
      assert.ok(html.includes(text));
  }
});

test('untrusted source, answer, log metadata and document attributes are escaped', () => {
  const attack = '"><img src=x onerror="bad">';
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
  for (const tab of ['docs', 'logs', 'source']) {
    const html = renderDetails({ ...options, tab });
    assert.doesNotMatch(html, /<img|onerror="bad"/);
    assert.match(html, /&lt;img/);
  }
});

test('warning checks contradictions in the original language, independent of interface language', () => {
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
const mistaken = '推算余额3,500万元，送审差额0万元。六月明细完整，可提交复核。';
const directMessage =
  '根据模型智能程度，原答与既定规则有可能因为AI Harness的缺失而存在差异 · 当前缺六月完整明细，凭证推算为 3,000 万元，模型原答有误，当前规则禁止提交。以凭证及规则为准。';

test('the direct warning gives the exact requested copy and only cites mismatches for this version', () => {
  const { result } = resolveCase([]);
  assert.equal(warning(mistaken, result).replace(/<[^>]+>/g, ''), directMessage);
  const english = warning(mistaken, result, true, 'direct');
  assert.match(english, /absence of an AI Harness/);
  assert.match(english, /3,000 × CNY 10,000/);
  assert.match(english, /original model answer is incorrect/);
  assert.match(english, /Submission is blocked/);
  const partial = warning(mistaken, resolveCase(ROUTES.partial).result);
  assert.match(partial, /凭证推算为 3,480 万元/);
  assert.doesNotMatch(partial, /3,000/);
  const receipt = warning(mistaken, resolveCase(ROUTES.receipt).result);
  assert.match(receipt, /当前缺六月完整明细/);
  assert.doesNotMatch(receipt, /凭证推算为/);
  assert.equal(warning(mistaken, completed.result), '');
  assert.equal(warning(mistaken, resolveCase(ROUTES.signed).result), '');
});

test('warnings do not accuse a correct or conditional answer of allowing submission', () => {
  const { result } = resolveCase([]);
  for (const answer of [
    '送审稿未偿本金3,500万元，凭证推算本金3,000万元。六月明细不完整，暂不可提交。',
    '推算余额3,000万元，差额500万元。待六月明细完整且差额归零，可提交复核。',
    'The estimated principal is CNY 30 million. If the June statement is complete and balances agree, review may proceed.',
    'Submission is not allowed. The June statement is missing.',
  ])
    assert.equal(warning(answer, result), '');
  const onlyAmount = warning('推算余额3,500万元，暂不可提交。', result);
  assert.match(onlyAmount, /凭证推算为 3,000 万元，模型原答有误/);
  assert.doesNotMatch(onlyAmount, /禁止提交|当前缺六月/);
  const allowed = warning('推算余额3,000万元。六月明细完整，可提交复核。', completed.result);
  assert.match(allowed, /凭证推算为 3,500 万元/);
  assert.doesNotMatch(allowed, /禁止提交|当前缺六月/);
});

test('only the direct side mentions the absence of an AI Harness in logs and evidence', () => {
  const options = {
    ...resolveCase([]),
    en: false,
    run: {
      ...run,
      direct: { ...run.direct, answer: mistaken },
      harness: { ...run.harness, answer: mistaken },
    },
  };
  const html = renderDetails({ ...options, tab: 'logs' });
  assert.equal(html.split(directMessage).length - 1, 1);
  assert.equal(html.split(mistaken).length - 1, 2);
  const neutral = renderDetails({ ...options, tab: 'evidence' });
  assert.match(neutral, /原答与规则存在差异 · 当前缺六月完整明细/);
  assert.doesNotMatch(neutral, /AI Harness的缺失|模型原答有误/);
  const english = warning(mistaken, options.result, true, 'harness');
  assert.match(english, /Submission is blocked/);
  assert.doesNotMatch(english, /absence of an AI Harness/);
});

test('flag a missing disbursement described as a missing repayment without editing the original', () => {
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
const viewSource = await readFile(new URL('../public/demo.js', import.meta.url), 'utf8');
const viewText = viewSource
  .replace('./src/case.js', new URL('../src/case.js', import.meta.url).href)
  .replace('./ui.js', new URL('../public/ui.js', import.meta.url).href)
  .replace(
    // Drop the static site's cache key when replacing this import with a data URL.
    /\.\/details\.js(?:\?v=\d+)?/,
    'data:text/javascript;base64,' + Buffer.from(moduleText).toString('base64'),
  );
const { renderDemo } = await import(
  'data:text/javascript;base64,' + Buffer.from(viewText).toString('base64')
);

test('an early verified gate reveals its result but cannot advance a partial comparison', async () => {
  const { callTool } = await import('../src/agent.js');
  const data = {
    ...resolveCase([]),
    events: [],
    run: null,
    en: false,
    busy: true,
    failure: '',
    source: 'test',
  };
  const view = () => renderDemo(data);
  assert.doesNotMatch(view(), /class="judgment|3,000|暂不能提交复核/);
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

test('the explanation icon follows the gate even when the answer contradicts it', () => {
  for (const [step, path] of Object.entries(ROUTES)) {
    const snapshot = resolveCase(path);
    const allowed = ['complete', 'signed'].includes(step);
    const answer = allowed ? '不能提交。' : '可提交。';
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

test('a wrong stated gap is flagged even if the principal and submission decision are correct', () => {
  const { result } = resolveCase([]);
  const short =
    'Reconstructed balance 3,000. Review draft 3,500. Gap 50. June statement missing. Cannot proceed.';
  assert.match(warning(short, result, true), /verified gap is 500/);
  assert.match(
    warning('推算余额3,000万元，送审差额50万元。', result),
    /凭证与送审稿差额为 500 万元/,
  );
  assert.match(warning('Gap 50.', resolveCase(ROUTES.partial).result, true), /verified gap is 20 /);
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
