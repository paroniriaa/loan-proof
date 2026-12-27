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
    './details.js',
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
