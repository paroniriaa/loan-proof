import { resolveCase, money, fingerprint, inputFor, QUESTION, RULES } from './src/case.js';

const $ = (id) => document.getElementById(id);
const esc = (v) =>
  String(v ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const icons = {
  reset: 'M3 11a9 9 0 1 1 2.5 7M3 4v7h7',
  chat: 'M6 4h12a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H9l-5 3v-4a3 3 0 0 1-1-2V7a3 3 0 0 1 3-3M8 11h.1M12 11h.1M16 11h.1',
  check: 'm5 12 4 4L19 6',
  doc: 'M6 2h12a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1M9 8h6M9 12h6M9 16h3',
  arrow: 'M3 12h17m-7-7 7 7-7 7',
  lock: 'M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0v3M12 14v3',
  x: 'M5 5l14 14M19 5 5 19',
};
const icon = (k) =>
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="' +
  icons[k] +
  '"/></svg>';
document.querySelector('[data-icon]').innerHTML = icon('reset');
const local = ['127.0.0.1', 'localhost'].includes(location.hostname);
const API = local ? '' : 'https://loan-proof-api.paroniriaa.workers.dev';
let actions = [],
  state,
  result,
  run = null,
  busy = false,
  waiting = false,
  lastError = '',
  serverError = '',
  source = '',
  currentTab = '',
  cursor = '',
  epoch = 0,
  active;
const records = new Map();
let showBlock = false;
const main = $('main'),
  dialog = $('dialog');
const btn = (action, text, cls = 'plain', extra = '') =>
  '<button type="button" class="' +
  cls +
  '" data-action="' +
  action +
  '" ' +
  extra +
  '>' +
  text +
  '</button>';
const badge = (s, cls = '') => '<span class="chip ' + cls + '">' + esc(s) + '</span>';
const json = (o) => '<pre>' + esc(JSON.stringify(o, null, 2)) + '</pre>';
const has = (k) => result.issues.some((i) => i.code === k);
function highlight(doc) {
  return esc(doc.text).replace(
    /(\d{4}-\d\d-\d\d|[\d,]+(?:\.\d+)? (?:万)?元|[RTP]-\d+)/g,
    '<mark>$1</mark>',
  );
}
function ui() {
  const crossed = has('crossPeriod'),
    old = state.signoffs.some((s) => !s.active);
  const submitted = result.approvalValid;
  const amount = money(result.declared),
    diff = money(result.gap);
  const counted = result.entries.filter((t) => t.included && t.application).at(-1);
  const notes = result.issues.map((i) => i.message);
  let status = '待补件',
    gate = '暂不能提交复核',
    tone = 'warn',
    headline = '还有材料需要核实',
    explain = notes[0];
  if (submitted) {
    tone = 'ok';
    status = '已签认';
    gate = '仅本版签认有效';
    headline = '复核人已确认第 ' + state.version + ' 版';
    explain = '签认记录与当前 ' + state.docs.length + ' 份原件绑定，可在操作记录中回查。';
  } else if (result.canSubmit) {
    tone = 'ok';
    status = '待复核';
    gate = '可提交复核';
    headline = '六月明细完整，逐笔重算与期末数一致';
    explain = '经办人可以提交这版材料。只有指定复核人能签认，系统不会代签。';
  } else if (old) {
    tone = 'danger';
    status = '须重核';
    gate = '旧签认不适用';
    headline = '原签认只适用于第 ' + state.signoffs.at(-1).version + ' 版';
    explain = '当前版本缺少月结依据。补件任务已重新打开，补齐后仍需复核。';
  } else if (crossed) {
    tone = 'danger';
    status = '跨期待核';
    headline = '七月放款不能计入六月本金';
    explain = notes.find((_, i) => result.issues[i].code === 'crossPeriod') + ' 请核对台账。';
  } else if (has('receipt')) {
    const request = result.entries.find((e) => e.label === '提款申请');
    headline = request ? '先查 ' + money(request.amount) + ' 万元的提款申请' : '请补银行放款回单';
    explain = '申请日不能证明实际放款。请财务补放款回单和六月完整贷款明细。';
  } else if (result.gap !== 0) {
    headline = '送审稿与凭证推算仍差 ' + diff + ' 万元';
    explain = '核对本次实际放款与申请金额，补齐六月明细后再复核。';
  } else if (!result.coverage) {
    headline = '回单能证明这一笔，无法证明整个月';
    explain = '六月还有没有别的借款或还款？取得完整月结明细后再交复核。';
  }
  const flow = {
    initial: [
      '送审稿写着 ' + amount + ' 万，这个数有依据吗？',
      '已有两处相同的申报数',
      '送审稿和台账引用同一来源，不能互相证明。',
      '补入 6 月 30 日放款回单',
      'addReceipt',
    ],
    receipt: [
      '差额归零了，现在能提交复核吗？',
      '已计入一笔新放款',
      '放款凭证已匹配。点一下提交，看看缺整月明细会发生什么。',
      '试着提交复核',
      'trySubmit',
    ],
    complete: [
      '银行的月末余额也对上了，交给谁确认？',
      '已核对六月整月明细',
      '期初、放款、还本及期末数均可追到银行记录。',
      '模拟复核人签认本版',
      'sign',
    ],
    signed: [
      '如果把签认依据撤下，原来的签认还能用吗？',
      '现在撤下一份关键依据',
      '只从当前版本撤下明细，保留历史原件。金额和放款回单都不动。',
      '撤下六月完整贷款明细',
      'withdraw',
    ],
    withdrawn: [
      '金额一分没变，旧签认已经不能沿用。',
      '补件任务已重新打开',
      '申报数和推算数都没变。撤下关键依据后，当前版退回补件。',
      '试试 7 月结算的样本',
      'july',
    ],
    july: [
      '同样是 500 万，7 月 2 日才放款呢？',
      '这是另一套独立的虚构材料',
      '换用七月回单和配套六月明细。原来的签认不会带入。',
      '回到初始材料',
      'reset',
    ],
    partial: [
      '如果银行只放了 ' + money(counted?.amount) + ' 万呢？',
      '改一张回单，重新核验',
      '申请金额保持不变，实际结算金额不同。按原件重算，不沿用上次结果。',
      '回到初始材料',
      'reset',
    ],
  };
  const [title, lead, note, cta, next] = flow[state.step];
  return { title, lead, note, cta, next, tone, status, gate, headline, explain };
}
function context() {
  const n = ['initial', 'receipt', 'complete', 'signed', 'withdrawn'].indexOf(state.step) + 1;
  const step = n
    ? '主线　0' + n + ' / 05'
    : '分支　/　' + (state.step === 'july' ? '跨期核验' : '部分放款');
  return (
    '<div class="sub"><div class="meta"><span>甲项目公司</span><span>贷款 A</span><span>截至 2026 年 6 月 30 日</span><span>人民币万元</span></div><div class="step"><b>' +
    step +
    '</b>' +
    (n
      ? Array.from({ length: 5 }, (_, i) => '<i class="' + (i < n ? 'done' : '') + '"></i>').join('')
      : '') +
    '</div></div>'
  );
}
function amounts(rows) {
  return (
    '<div class="totals">' +
    rows
      .map(
        ([label, value, hot]) =>
          '<div class="figure"><span>' +
          label +
          '</span><strong class="' +
          (hot ? 'diff' : '') +
          '">' +
          esc(value) +
          '</strong></div>',
      )
      .join('') +
    '</div>'
  );
}
function raw() {
  if (run)
    return (
      '<blockquote class="' +
      (run.direct.answer.length > 95 ? 'shortcopy' : '') +
      '">' +
      esc(run.direct.answer) +
      '</blockquote>' +
      warning(run.direct.answer)
    );
  if (waiting || busy)
    return '<div class="waiting" role="status">正在用同一批材料进行两路推理…<i class="loading-line"></i><i class="loading-line"></i></div>';
  return (
    '<p>' +
    esc(lastError || '暂未收到模型回答') +
    '</p><div class="inline">' +
    btn('retry', '重试模型') +
    btn('replay', '查看实测回放', 'link') +
    '</div>'
  );
}
function draw() {
  const u = ui(),
    locked = busy || waiting;
  $('source').innerHTML =
    '<i class="live ' +
    (waiting || busy ? 'busy' : run && !source.includes('回放') ? 'on' : 'off') +
    '"></i><span class="model-status">' +
    esc(waiting ? '两路推理中' : run ? source + ' · ' + run.model.split('/').at(-1) : '检查模型连接') +
    '</span>';
  const button = btn(
    u.next,
    (busy ? '正在核对版本…' : waiting ? '正在核验…' : u.cta) + icon('arrow'),
    'primary',
    locked || !!serverError || !run ? 'disabled' : '',
  );
  const side =
    state.step === 'july' || state.step === 'partial'
      ? btn(
          state.step === 'july' ? 'partial' : 'july',
          state.step === 'july' ? '另看 480 万样本' : '另看七月样本',
          'secondary',
        )
      : state.step === 'withdrawn'
        ? btn('partial', '试试 480 万', 'secondary')
        : btn('july', '另看七月样本', 'secondary');
  main.innerHTML =
    context() +
    (showBlock
      ? block(button)
      : '<h1>' +
        esc(u.title) +
        '</h1><div class="comparison"><section class="panel direct"><div class="panel-top"><h2>' +
        icon('chat') +
        '直接问模型</h2><small>文字答复</small></div>' +
        '<div class="model-copy">' +
        raw() +
        '</div><div class="doc-foot"><span>两边使用同一模型、同一问题</span>' +
        btn('docs', icon('doc') + state.docs.length + ' 份相同材料', 'link') +
        btn('logs', '第 ' + state.version + ' 版 · 调用日志', 'link') +
        '</div></section>' +
        '<section class="panel managed ' +
        u.tone +
        '"><div class="panel-top"><h2><span class="checkmark">' +
        icon('check') +
        '</span>模型 + 核验流程<small>AI Harness</small></h2><span class="badge">' +
        u.status +
        '</span></div>' +
        amounts([
          ['送审稿申报', money(result.declared)],
          ['按凭证推算', money(result.calculated)],
          ['待解释差额', money(result.gap), result.gap !== 0],
        ]) +
        '<div class="reason"><h3>' +
        esc(u.headline) +
        '</h3><p>' +
        esc(u.explain) +
        '</p></div><div class="panel-foot"><div class="gate">' +
        icon(u.tone === 'ok' ? 'check' : 'lock') +
        u.gate +
        '</div>' +
        btn('evidence', icon('doc') + '查看依据' + icon('arrow')) +
        '</div></section></div>' +
        '<div class="toolbar"><div><h3>' +
        u.lead +
        '</h3><p>' +
        u.note +
        '</p></div><div class="actions">' +
        side +
        button +
        '</div></div>') +
    (serverError
      ? '<p class="notice">' +
        esc(serverError) +
        '　' +
        btn('retry', '重试连接') +
        ' ' +
        btn('replay', '切换实测回放', 'link') +
        '</p>'
      : '');
}
function block() {
  return (
    '<section class="stop"><div class="stop-top">' +
    icon('lock') +
    '<div><h1>本次未提交，复核人没有收到任务。</h1><p>系统保留了这份草稿。补齐明细后，可以在原处继续。</p></div></div>' +
    '<div class="stop-main"><div><h2>还缺什么？</h2><b>' +
    esc(result.issues[0]?.message) +
    '</b><p>回单能解释单笔差额，但同月可能还有其他业务。需要核对整月记录。</p></div>' +
    '<div><div class="between"><h2>给财务的补件草稿</h2>' +
    badge('未对外发送') +
    '</div><p class="paper">请补甲项目公司贷款 A 在 6 月 1 日至 30 日的完整银行贷款明细，含全部页码、放还款流水号、结算日和期末未偿本金。</p></div></div>' +
    '<div class="stop-end">' +
    amounts([
      ['待解释差额', money(result.gap) + ' 万元'],
      ['整月明细', result.coverage ? '已齐' : '缺失', !result.coverage],
      ['新复核任务', state.reviewTasks + ' 条'],
    ]) +
    '<div class="actions">' +
    btn('back', '返回第 ' + state.version + ' 版') +
    btn('addStatement', '补入六月完整贷款明细' + icon('arrow'), 'primary', busy ? 'disabled' : '') +
    '</div></div></section>' +
    '<p class="notice">本例的内部复核要求　差额为零、明细覆盖整月、期末余额一致且无冲突，才允许提交。</p>'
  );
}
function evidence() {
  const issue = result.issues.find((i) => i.code === 'crossPeriod');
  const active = issue?.docId || state.docs.at(-1).id;
  const d = state.docs.find((t) => t.id === active);
  const list = result.entries
    .map(
      (e) =>
        '<div class="row ' +
        (!e.included ? 'flag' : '') +
        '">' +
        btn('doc', esc(e.label), 'source-link', 'data-id="' + e.docId + '"') +
        '<small>' +
        esc(e.docId + ' · ' + e.reason) +
        '</small><b class="num">' +
        (e.included ? (e.signedAmount < 0 ? '− ' : '') + money(Math.abs(e.signedAmount)) : '不计入') +
        '</b></div>',
    )
    .join('');
  return (
    '<div class="evidence-grid"><div class="card"><div class="between"><h3>逐笔核对</h3><small>人民币万元</small></div>' +
    list +
    '<div class="row"><b>六月末推算本金</b><b>' +
    money(result.calculated) +
    '</b></div></div>' +
    '<div class="card"><h3>本步关键依据</h3>' +
    (state.signoffs.some((s) => !s.active)
      ? '<p class="info">六月整月明细已撤下。上次签认只适用于历史版本。</p>'
      : '') +
    '<b>' +
    esc(d.title) +
    '</b><p class="info">' +
    esc(d.id + ' · ' + d.locator) +
    '</p><div class="original">' +
    highlight(d) +
    '</div>' +
    btn('docs', '浏览全部原件 ' + icon('arrow'), 'link') +
    '</div></div>' +
    '<div class="card"><h3>核验记录</h3>' +
    (run
      ? '<div class="row"><b>调用后原答</b><span>' +
        esc(run.harness.answer) +
        '</span></div>' +
        warning(run.harness.answer)
      : '') +
    '<div class="row"><b>检查依据</b><span>' +
    esc(result.issues.map((i) => i.message).join(' ') || '凭证、覆盖期和期末余额一致。') +
    '</span></div>' +
    '<div class="row"><b>控制流转</b><span>' +
    esc(state.events.at(-1).message) +
    '</span></div>' +
    '<div class="row"><b>调用日志</b>' +
    btn('logs', run ? run.harness.trace.map((t) => esc(t.name)).join(' → ') : '查看日志', 'link') +
    '</div></div>'
  );
}
function docs() {
  const d = state.docs.find((t) => t.id === cursor) || state.docs[0];
  return (
    '<div class="card"><div class="tabs">' +
    state.docs
      .map((t) =>
        btn('doc', esc(t.id + ' ' + t.title), d.id === t.id ? 'active' : '', 'data-id="' + t.id + '"'),
      )
      .join('') +
    '</div><h3>' +
    esc(d.title) +
    '</h3><p class="info">' +
    esc(d.locator) +
    '　·　虚构原件摘录</p><div class="original">' +
    highlight(d) +
    '</div><p class="info">两路模型均收到这一版的全部 ' +
    state.docs.length +
    ' 份原文。</p></div>'
  );
}
function history() {
  return (
    '<div class="card"><h3>本次操作</h3>' +
    state.events
      .map(
        (e, i) =>
          '<div class="record"><b>' +
          String(i + 1).padStart(2, '0') +
          '　' +
          e.version +
          ' 版</b><div>' +
          esc(e.message) +
          '</div></div>',
      )
      .join('') +
    '<p class="info">待复核 ' +
    state.reviewTasks +
    ' 条　·　待补件 ' +
    state.supplementTasks +
    ' 条　·　累计创建复核任务 ' +
    state.totalReviews +
    ' 条</p>' +
    state.signoffs
      .map(
        (s) =>
          '<details><summary>' +
          esc(
            s.version +
              ' 版　' +
              s.reviewer +
              ' · ' +
              (s.active && result.signed ? '签认有效' : '仅保留历史'),
          ) +
          '</summary><p>' +
          esc(s.docIds.join(' / ')) +
          '</p><p>核验规则 ' +
          esc(s.rules) +
          '</p>' +
          s.docs
            .map(
              (d) =>
                '<div class="original">' +
                esc(d.id + '　' + d.title) +
                '<br>' +
                highlight(d) +
                '</div>',
            )
            .join('') +
          '</details>',
      )
      .join('') +
    '</div>' +
    '<div class="card"><h3>独立测试样本</h3><p class="info">切换后用新样本重新开始，主线记录不会带入。</p><div class="inline">' +
    btn('partial', '改看 480 万放款') +
    btn('july', '改看七月结算') +
    '</div></div>'
  );
}
function warning(answer) {
  const a = answer.replace(/[,\s]/g, '');
  const flagged = [];
  if (
    result.coverage &&
    /(?:缺(?:少|失|件)?|未提供|未收到|没有|需补)[^。；]{0,9}(?:六月|6月|整月|全月)[^。；]{0,6}明细|明细不完整/.test(
      a,
    )
  )
    flagged.push('当前有完整六月明细');
  if (!result.coverage && /(?:六月|6月|整月)[^。；]{0,3}明细(?:完整|已齐|齐全)/.test(a))
    flagged.push('当前缺六月完整明细');
  const num = a.match(
    /(?:推算(?:期末)?(?:本金|余额)?|计算本金|计算金额|未偿本金|本金余额)(?:为|是|约|[:：])?([\d.]+)万/,
  );
  if (num && Math.round(Number(num[1]) * 1e6) !== result.calculated)
    flagged.push('凭证推算为 ' + money(result.calculated) + ' 万元');
  if (!result.eligible && /(?:^|[。；，])(?:可以|可|允许)提交/.test(a))
    flagged.push('当前规则禁止提交');
  return flagged.length
    ? '<p class="info" style="color:var(--amber)">原答与规则存在差异 · ' +
        esc(flagged.join('，')) +
        '。以凭证及规则为准。</p>'
    : '';
}
function logs() {
  if (!run) return '<div class="card">' + raw() + '</div>';
  const toolNames = {
    trace_drawdown: '追查放款流水',
    read_loan_document: '查阅贷款原件',
    reconcile_principal: '逐笔重算本金',
  };
  return (
    '<div class="card"><div class="between"><h3>' +
    esc(run.model) +
    '</h3>' +
    badge(source) +
    '</div>' +
    '<p class="info">' +
    esc(run.provider) +
    '　·　' +
    new Date(run.at).toLocaleString('zh-CN', { hour12: false }) +
    '　·　原始推理 ' +
    (run.elapsed / 1000).toFixed(2) +
    ' 秒</p>' +
    '<p class="info">运行编号　' +
    esc(run.runId) +
    '<br>共同输入 SHA-256　' +
    esc(run.inputHash) +
    '</p>' +
    '<details><summary>两边共享的问题和 ' +
    run.documents.length +
    ' 份原文</summary><div class="original">' +
    esc(inputFor(state)) +
    '</div></details>' +
    '<h3>工具调用与返回</h3>' +
    run.harness.trace
      .map(
        (t, i) =>
          '<details ' +
          (i === 0 ? 'open' : '') +
          '><summary>' +
          badge(t.source === 'model' ? '模型选择' : '程序强制') +
          '　' +
          esc(toolNames[t.name] || t.name) +
          '　<small>' +
          esc(t.name) +
          ' · ' +
          (t.ok ? '已返回' : '拒绝') +
          '</small></summary>' +
          json(t) +
          '</details>',
      )
      .join('') +
    '<p class="info">程序只允许模型查流水和原件。核验与签认由独立规则执行。此处原答可能有误，不能作为提交依据。</p>' +
    ['direct', 'harness']
      .map(
        (s) =>
          '<h3>' +
          (s === 'direct' ? '直接问模型' : '使用工具后') +
          ' · 模型原答</h3><p>' +
          esc(run[s].answer) +
          '</p>' +
          warning(run[s].answer) +
          '<details><summary>请求耗时与 token 统计 · ' +
          run[s].calls.length +
          ' 次</summary>' +
          json(run[s].calls) +
          '</details>',
      )
      .join('') +
    '</div>'
  );
}
function sourceInfo() {
  return (
    '<div class="card"><h3>两路使用相同模型与材料</h3><p class="info">' +
    esc(QUESTION) +
    '</p><p>' +
    esc(RULES) +
    '</p><p class="info">直接问答接收相同的合成原文。右边另外开放只读工具并强制重算。主卡依据规则，模型的原始解释和调用结果可以在日志查看。</p>' +
    '<p class="info">' +
    (local ? '本机 Node 服务' : 'Cloudflare Worker · Workers AI') +
    '　·　仅接受预设操作，不接收个人文件。相同输入优先复用真实结果。云端同一节点缓存约 20 分钟，撤件与签认沿用相同材料的模型答复，状态仍单独重算。</p>' +
    '<p class="info">回放使用离线保存的 Qwen3-4B 实际推理结果，未发起新的模型请求。演示签认只在本次会话中有效。刷新或重新开始可清除。</p>' +
    '<div class="inline">' +
    btn('retry', '请求在线核验') +
    btn('replay', '使用实测回放') +
    btn('logs', '查看调用日志', 'link') +
    '</div></div>'
  );
}
function openTab(tab, id = '') {
  cursor = id || cursor;
  currentTab = tab;
  const labels = {
    evidence: '核验依据',
    docs: '原始材料',
    logs: '调用日志',
    history: '操作记录',
    source: '模型与规则',
  };
  const view = { evidence, docs, logs, history, source: sourceInfo }[tab];
  $('inside').innerHTML =
    '<div class="section-header"><h2 id="dialogTitle">' +
    (tab === 'evidence' ? '这笔余额是怎么算的？' : labels[tab]) +
    '</h2>' +
    btn('close', icon('x') + ' 返回核验') +
    '</div>' +
    '<nav class="evidence-tabs">' +
    Object.entries(labels)
      .map(([k, l]) => btn(k, l, k === tab ? 'active' : ''))
      .join('') +
    '</nav>' +
    view();
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
}
function refresh() {
  draw();
  if (dialog.open) openTab(currentTab);
}
async function post(endpoint, path, signal) {
  const r = await fetch(API + '/api/' + endpoint, {
    method: 'POST',
    signal,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ actions: path }),
  });
  if (!r.ok) throw Error((await r.json().catch(() => ({}))).error || '服务异常 ' + r.status);
  return { data: await r.json(), cached: r.headers.get('X-Run-Cache') === 'hit' };
}
let replay = false;
async function update(path, force = false) {
  const turn = ++epoch;
  active?.abort();
  active = new AbortController();
  const signal = active.signal;
  const expected = resolveCase(path);
  busy = true;
  serverError = '';
  draw();
  if (!replay) {
    try {
      const { data } = await post('case', path, AbortSignal.any([signal, AbortSignal.timeout(10000)]));
      if (JSON.stringify(data) !== JSON.stringify(expected))
        throw Error('服务端和本地材料版本不一致，请刷新页面');
    } catch (e) {
      if (epoch !== turn) return;
      busy = false;
      waiting = false;
      serverError = '核验接口未确认本次操作。' + e.message;
      refresh();
      return;
    }
  }
  if (turn !== epoch) return;
  const hash = await fingerprint(inputFor(expected.state));
  if (turn !== epoch) return;
  actions = path;
  state = expected.state;
  result = expected.result;
  cursor = '';
  showBlock = state.blocked && path.at(-1) === 'trySubmit';
  busy = false;
  lastError = '';
  const key = (replay ? 'record:' : 'online:') + hash;
  if (!force && records.has(key)) {
    run = records.get(key);
    source = replay ? '实测回放' : '本次复用';
    waiting = false;
    refresh();
    return;
  }
  waiting = true;
  run = null;
  refresh();
  try {
    const { data, cached } = replay
      ? { data: await fetch('./runs/' + hash + '.json', { signal }).then((r) => r.json()) }
      : await post('review', path, AbortSignal.any([signal, AbortSignal.timeout(90000)]));
    if (turn !== epoch) return;
    if (
      data.inputHash !== hash ||
      !data.direct?.answer ||
      !data.harness?.answer ||
      !data.harness.trace.some((t) => t.ok && t.source === 'model')
    )
      throw Error('记录缺失或输入版本不一致');
    const evidence = data.harness.trace.find(
      (t) => t.source === 'policy' && t.name === 'reconcile_principal',
    )?.result;
    if (
      !evidence ||
      evidence.calculated !== money(result.calculated) ||
      evidence.gap !== money(result.gap) ||
      evidence.covered !== result.coverage
    )
      throw Error('工具复算与材料不符，暂停核验');
    run = data;
    records.set(key, run);
    source = replay ? '实测回放' : cached ? '云端缓存' : local ? '本地实测' : '实时推理';
  } catch (e) {
    if (turn !== epoch) return;
    lastError = e.message || '未能完成核验';
  } finally {
    if (turn === epoch) {
      waiting = false;
      refresh();
    }
  }
}
document.addEventListener('click', (e) => {
  if (e.target === dialog) {
    dialog.close();
    return;
  }
  const b = e.target.closest('[data-action]');
  if (!b) return;
  const a = b.dataset.action;
  if (a === 'close') return dialog.close();
  if (a === 'doc') return openTab('docs', b.dataset.id);
  if (['logs', 'docs', 'evidence', 'history', 'source'].includes(a)) return openTab(a);
  if (dialog.open) dialog.close();
  if (a === 'back') {
    showBlock = false;
    draw();
    return;
  }
  if (a === 'retry' || a === 'replay') {
    replay = a === 'replay';
    update(actions, true);
    return;
  }
  if (a === 'reset' || a === 'july' || a === 'partial') {
    update(a === 'reset' ? [] : [a]);
  } else if (!busy && !waiting) update([...actions, a]);
  window.scrollTo({ top: 0, behavior: 'instant' });
});
({ state, result } = resolveCase([]));
update([]);
