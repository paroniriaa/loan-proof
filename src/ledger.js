import { DOCUMENTS } from './materials.js';

// One explicitly scoped exercise, not a parser for arbitrary bank statements.
const RULESET = 'principal-cny-v1';
const SCOPE = '借款人 甲项目公司｜合同 贷款 A｜分项 01｜币种 人民币';
const OPEN = '2026-05-31';
const FROM = '2026-06-01';
const TO = '2026-06-30';
const BASE = ['M01', 'M02', 'M03', 'M04', 'M05', 'M06'];

class EvidenceError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function requireEvidence(ok, code, message) {
  if (!ok) throw new EvidenceError(code, message);
}

function exact(n) {
  requireEvidence(Number.isSafeInteger(n), 'amount', '金额超出本次可精确核算的范围。');
  return n;
}

// Parse decimal strings before doing any arithmetic. A 万元 has 1,000,000 fen.
export function parseFen(value) {
  const parts = /^([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.([0-9]+))?\s*(万元|元)$/.exec(value);
  requireEvidence(parts, 'amount', '金额或单位无法识别，请核对原件。');
  const [, whole, fraction = '', unit] = parts;
  const places = unit === '元' ? 2 : 6;
  requireEvidence(fraction.length <= places, 'amount', '金额精度超过分，请核对原件。');
  return exact(Number(whole.replaceAll(',', '') + fraction.padEnd(places, '0')));
}

function date(value) {
  const parsed = new Date(value + 'T00:00:00Z');
  requireEvidence(
    /^\d{4}-\d\d-\d\d$/.test(value) &&
      Number.isFinite(parsed.getTime()) &&
      parsed.toISOString().slice(0, 10) === value,
    'date',
    '日期不完整或不存在。',
  );
  return value;
}

function transaction(doc, line, split, page) {
  const match =
    /^流水 ([A-Z]+-\d+)｜结算日 (\S+)｜(放款本金|归还本金|本息合计) ([^｜]+)(?:｜关联申请 ([A-Z]+-\d+))?$/.exec(
      line,
    );
  requireEvidence(match, 'transaction', '缺少流水号、结算日或可识别的本金金额。');
  const [, ref, day, kind, raw, application] = match;
  const draw = kind === '放款本金';
  let amount = parseFen(raw);
  let interest = null;
  if (kind === '本息合计') {
    const breakdown = /^其中还本 ([^｜]+)｜利息 (.+)$/.exec(split || '');
    requireEvidence(breakdown, 'split', '缺还本付息分项，不能将本息合计视为本金。');
    const principal = parseFen(breakdown[1]);
    interest = parseFen(breakdown[2]);
    requireEvidence(exact(principal + interest) === amount, 'split', '本息合计与本金、利息分项不符。');
    amount = principal;
  } else {
    requireEvidence(!split, 'transaction', '流水含有未识别的金额分项。');
  }
  return {
    docId: doc.id,
    locator: page ? '第 ' + page + ' 页 · ' + ref : doc.locator,
    excerpt: split ? line + '\n' + split : line,
    date: date(day),
    ref,
    application,
    label: draw ? '放款本金' : '归还本金',
    amount,
    signedAmount: draw ? amount : -amount,
    interest,
  };
}

function statement(doc, lines) {
  const first = /^第 1 页 \/ 共 2 页｜期间 (\S+) 至 (\S+)｜期初本金 (.+)$/.exec(lines[0]);
  const second = lines.indexOf('第 2 页 / 共 2 页');
  const last = /^(\S+) 日终｜期末本金 (.+)$/.exec(lines.at(-1));
  requireEvidence(
    first && second > 0 && second < lines.length - 1 && last,
    'coverage',
    '六月明细页码、期间或期末栏不完整，请补齐两页。',
  );
  requireEvidence(
    first[1] === FROM && first[2] === TO && last[1] === TO,
    'coverage',
    '明细须覆盖 6 月 1 日至 6 月 30 日日终。',
  );
  const transactions = [];
  for (let i = 1; i < lines.length - 1; i++) {
    if (i === second) continue;
    const tx = transaction(doc, lines[i], null, i < second ? 1 : 2);
    requireEvidence(inPeriod(tx), 'coverage', '六月银行明细中出现了本月以外的结算记录。');
    transactions.push(tx);
  }
  return { opening: parseFen(first[3]), closing: parseFen(last[2]), transactions, id: doc.id };
}

function inPeriod(tx) {
  return tx.date >= FROM && tx.date <= TO;
}

function sameTransaction(a, b) {
  return (
    a.date === b.date && a.label === b.label && a.amount === b.amount && a.application === b.application
  );
}

function readDocument(doc, facts) {
  const [header, ...lines] = doc.text.trim().split(/\r?\n/);
  requireEvidence(header === SCOPE, 'scope', '借款人、合同、分项或币种不符，此件不能用于本笔贷款。');
  const body = lines.join('\n');
  let m;
  if ((m = /^截至 (\S+) 日终，未偿本金 (.+)。数据摘自融资台账 D8。$/.exec(body))) {
    requireEvidence(m[1] === TO, 'date', '送审稿的核验时点不符。');
    facts.claims.push({ id: doc.id, amount: parseFen(m[2]) });
  } else if (
    (m = /^A8 日期 (\S+)｜B8 当月提款 ([^｜]+)｜C8 当月还本 ([^｜]+)｜D8 期末本金 (.+)$/.exec(body))
  ) {
    requireEvidence(m[1] === TO, 'date', '台账的核验时点不符。');
    facts.ledgers.push({
      id: doc.id,
      drawn: parseFen(m[2]),
      paid: parseFen(m[3]),
      amount: parseFen(m[4]),
    });
  } else if ((m = /^(\S+) 日终｜期末本金 (.+)$/.exec(body))) {
    requireEvidence(m[1] === OPEN, 'date', '期初基准须为五月末银行贷款本金。');
    const amount = parseFen(m[2]);
    facts.openings.push({
      docId: doc.id,
      date: m[1],
      label: '期初本金',
      amount,
      signedAmount: amount,
      excerpt: body,
      locator: doc.locator,
    });
  } else if ((m = /^申请编号 ([A-Z]+-\d+)｜申请日 (\S+)｜申请提款 (.+)$/.exec(body))) {
    const request = {
      docId: doc.id,
      ref: m[1],
      date: date(m[2]),
      label: '提款申请',
      amount: parseFen(m[3]),
      signedAmount: 0,
      excerpt: body,
      locator: doc.locator,
    };
    requireEvidence(inPeriod(request), 'date', '申请日期不在本期，请复核关联关系。');
    facts.requests.push(request);
  } else if (body.startsWith('流水 ')) {
    requireEvidence(lines.length <= 2, 'transaction', '请核对无法识别的流水附加行。');
    facts.receipts.push(transaction(doc, lines[0], lines[1]));
  } else if (body.startsWith('第 ')) {
    facts.statements.push(statement(doc, lines));
  } else {
    throw new EvidenceError('format', '未识别的凭证格式，请核对原件。');
  }
}

function collect(docs, issue) {
  const facts = { claims: [], ledgers: [], openings: [], requests: [], receipts: [], statements: [] };
  const seen = new Map();
  for (const doc of docs) {
    if (!doc?.id || typeof doc.text !== 'string') {
      issue('format', '凭证缺少编号或原文。');
      continue;
    }
    if (seen.has(doc.id)) {
      if (seen.get(doc.id) !== doc.text) issue('duplicate', '同一材料编号对应不同原文。', doc.id);
      continue;
    }
    seen.set(doc.id, doc.text);
    try {
      readDocument(doc, facts);
    } catch (err) {
      if (!(err instanceof EvidenceError)) throw err;
      issue(err.code, err.message, doc.id);
    }
  }
  return facts;
}

function unique(rows, code, label, issue) {
  if (rows.length === 1) return rows[0];
  issue(code, rows.length ? label + '存在多个版本，请先核实。' : '缺少' + label + '。');
  return null;
}

// The receipts produce the independent reconstruction. The monthly statement
// corroborates every movement, so it can never increase the balance a second time.
function rollForward(facts, opening, issue, entries) {
  const receipts = new Map();
  // Never resolve competing receipts by picking whichever was uploaded first.
  const disputed = new Set();
  for (const tx of facts.receipts) {
    const other = receipts.get(tx.ref);
    if (other && (!sameTransaction(tx, other) || other.interest !== tx.interest)) {
      disputed.add(tx.ref);
    }
    receipts.set(tx.ref, tx);
  }
  receipts.clear();
  if (opening) entries.push({ ...opening, included: true, reason: '五月末银行明细，作为六月期初。' });
  for (const tx of facts.receipts) {
    if (disputed.has(tx.ref)) {
      issue('duplicate', '同一流水 ' + tx.ref + ' 的日期、金额或分项冲突。', tx.docId);
      entries.push({ ...tx, included: false, reason: '流水信息冲突，暂停复核。' });
      continue;
    }
    if (receipts.has(tx.ref)) {
      entries.push({ ...tx, included: false, reason: '同一银行流水只计一次。' });
      continue;
    }
    receipts.set(tx.ref, tx);
    if (!inPeriod(tx)) {
      const reason = tx.date > TO ? '结算日在六月末之后，不计入六月。' : '期初以前的交易，不重复计入。';
      entries.push({ ...tx, included: false, reason });
      if (tx.date > TO && tx.application)
        issue(
          'crossPeriod',
          '跨期待核，' + tx.ref + ' 于 ' + tx.date + ' 结算，不计入六月。',
          tx.docId,
        );
      continue;
    }
    const reason = tx.interest !== null ? '只减还本分项，利息不冲减本金。' : '按六月银行结算日计入。';
    entries.push({ ...tx, included: true, reason });
  }

  for (const req of facts.requests) {
    const linked = [...receipts.values()].filter((tx) => tx.application === req.ref);
    entries.push({
      ...req,
      included: false,
      reason:
        linked.length === 1
          ? '仅为申请，按关联流水 ' + linked[0].ref + ' 的结算日判断。'
          : '申请日不能证明实际放款。',
    });
    if (!linked.length) issue('receipt', '缺少申请 ' + req.ref + ' 对应的银行放款回单。', req.docId);
    else if (linked.length !== 1 || linked[0].date < req.date || linked[0].signedAmount <= 0) {
      issue('link', '申请 ' + req.ref + ' 的结算关联有歧义，请核实流水号和日期。', req.docId);
    }
  }
  for (const tx of receipts.values()) {
    if (tx.application && !facts.requests.some((req) => req.ref === tx.application)) {
      issue('link', '缺少关联提款申请 ' + tx.application + '。', tx.docId);
    }
  }

  const current = new Map([...receipts].filter(([, tx]) => inPeriod(tx)));
  if (!current.size) issue('receipt', '缺少本月银行交易凭证。');
  return current;
}

function matchStatement(month, opening, current, entries, issue) {
  if (opening && month.opening !== opening.amount)
    issue('openingMismatch', '六月期初与五月银行期末不符。', month.id);
  const seen = new Set();
  for (const tx of month.transactions) {
    const original = current.get(tx.ref);
    const agrees = original && sameTransaction(original, tx);
    if (seen.has(tx.ref))
      issue('duplicate', '银行月结单内流水 ' + tx.ref + ' 重复，请复核。', tx.docId);
    if (!original) issue('receipt', '缺少月结单流水 ' + tx.ref + ' 的独立回单。', tx.docId);
    else if (!agrees) issue('conflict', '流水 ' + tx.ref + ' 的银行明细与回单不符。', tx.docId);
    seen.add(tx.ref);
    entries.push({
      ...tx,
      included: false,
      reason: agrees ? '银行明细与回单对应，已计一次。' : '银行明细与回单未核平，暂停复核。',
    });
  }
  for (const ref of current.keys()) {
    if (!seen.has(ref)) issue('conflict', '银行整月明细缺少流水 ' + ref + '。', month.id);
  }
}

// Store the small, public fixture itself with a sign-off so the original can
// still be inspected after withdrawal, even if the same document ID is reused.
function snapshot(docs) {
  return JSON.stringify(docs.map((d) => [d.id, d.title, d.locator, d.text]));
}

export function audit(state) {
  const issues = [],
    entries = [];
  function issue(code, message, docId) {
    issues.push({ code, message, ...(docId ? { docId } : {}) });
  }
  const facts = collect(state.docs, issue);
  const claim = unique(facts.claims, 'claim', '送审稿', issue);
  const ledger = unique(facts.ledgers, 'ledger', '融资台账', issue);
  const opening = unique(facts.openings, 'opening', '五月末银行贷款明细', issue);
  const current = rollForward(facts, opening, issue, entries);
  const month = unique(facts.statements, 'statement', '六月完整银行贷款明细（两页及期末本金）', issue);
  if (month) matchStatement(month, opening, current, entries, issue);
  const declared = claim?.amount ?? null;
  const bankBalance = month?.closing ?? null;
  if (ledger && ledger.amount !== declared && claim)
    issue('ledger', '台账 D8 与送审稿未偿本金不一致。', ledger.id);
  let calculated = null;
  try {
    const rows = [...current.values()];
    const drawn = rows.reduce((n, tx) => exact(n + Math.max(0, tx.signedAmount)), 0);
    const paid = rows.reduce((n, tx) => exact(n - Math.min(0, tx.signedAmount)), 0);
    if (opening && current.size && !issues.some((e) => e.code === 'split' || e.code === 'duplicate')) {
      calculated = exact(exact(opening.amount + drawn) - paid);
      if (calculated < 0) issue('amount', '推算本金为负，请复核流水。');
    }
    if (month && ledger && (drawn !== ledger.drawn || paid !== ledger.paid)) {
      issue('activity', '台账本月提款或还本与已核流水不一致。', ledger.id);
    }
  } catch (err) {
    if (!(err instanceof EvidenceError)) throw err;
    issue(err.code, err.message);
  }
  const gap =
    declared === null || calculated === null || !Number.isSafeInteger(declared - calculated)
      ? null
      : declared - calculated;
  if (gap !== null && gap !== 0) issue('gap', '送审稿与本期凭证推算金额不一致。', claim.id);
  if (month && calculated !== null && bankBalance !== calculated) {
    issue('bankMismatch', '逐笔推算与银行期末本金不一致。', month.id);
  }
  const coverage = Boolean(month);
  const eligible = coverage && gap === 0 && bankBalance === calculated && issues.length === 0;
  const signoffs = state.signoffs ?? [];
  const signed =
    eligible &&
    state.step === 'signed' &&
    signoffs.some(
      (s) =>
        s.active &&
        s.version === state.version &&
        s.rules === RULESET &&
        snapshot(s.docs) === snapshot(state.docs),
    );
  if (state.step === 'signed' && !signed) issue('invalidated', '当前材料与签认时不符，旧签认不适用。');
  // Readiness depends on the evidence, independently of the presentation step.
  // A sign-off with changed evidence first needs explicit invalidation.
  const canSubmit = eligible && !signoffs.some((s) => s.active);
  return {
    declared,
    calculated,
    gap,
    bankBalance,
    canSubmit,
    signed,
    approvalValid: signed,
    eligible,
    needsReview: canSubmit,
    issues,
    entries,
    coverage,
  };
}

function copyDocument(id) {
  return { ...DOCUMENTS[id] };
}

function start(july) {
  const version = july ? 'B1' : '01';
  const ids = july ? [...BASE, 'M09', 'M10'] : BASE;
  return {
    step: july ? 'july' : 'initial',
    version,
    blocked: false,
    docs: ids.map(copyDocument),
    reviewTasks: 0,
    totalReviews: 0,
    supplementTasks: 1,
    signoffs: [],
    events: [
      {
        type: 'start',
        version,
        message: july ? '七月独立样本，与主线分开核验。' : '收到六份材料，建立核验草稿。',
      },
    ],
  };
}

export function createCase() {
  return start(false);
}

// This is a local role simulation. A real submission service must authenticate
// the reviewer and recheck the stored version inside its own transaction.
export function transition(state, action) {
  if (action === 'reset') return createCase();
  if (action === 'july') return start(true);
  if (action === 'partial') {
    const example = start(false);
    const receipt = copyDocument('M07');
    receipt.text = receipt.text.replace('5,000,000.00 元', '4,800,000.00 元');
    example.docs.push(receipt);
    example.step = 'partial';
    example.version = 'C1';
    example.events = [
      { type: 'start', version: 'C1', message: '独立样本，六月放款回单金额改为 480 万元。' },
    ];
    return example;
  }

  const { step, version } = state;
  const latest = state.events.at(-1)?.type;
  if (
    (action === 'trySubmit' && latest === 'blocked') ||
    (action === latest && ['addReceipt', 'addStatement', 'sign', 'withdraw'].includes(action))
  ) {
    return state;
  }

  const next = { ...state, blocked: false, events: [...state.events] };
  function event(type, message) {
    next.events.push({ type, version: next.version, message });
  }
  if (action === 'addReceipt' && step === 'initial' && version === '01') {
    next.step = 'receipt';
    next.version = '02';
    next.docs = [...state.docs, copyDocument('M07')];
    event(action, '补入放款回单 T-630，仍需六月整月明细。');
  } else if (action === 'trySubmit' && step === 'receipt' && version === '02') {
    const result = audit(state);
    if (result.canSubmit) throw new Error('该版本无需模拟拦截。');
    next.blocked = true;
    next.supplementTasks = 1;
    event('blocked', '提交被拦截，保留草稿。新增复核任务 0 条，补件说明未发送。');
  } else if (action === 'addStatement' && step === 'receipt' && version === '02') {
    next.step = 'complete';
    next.version = '03';
    next.docs = [...state.docs, copyDocument('M08')];
    next.supplementTasks = audit(next).canSubmit ? 0 : 1;
    event(action, '补入六月银行贷款明细，按流水核对并重算。');
  } else if (action === 'sign' && step === 'complete' && version === '03') {
    if (!audit(state).canSubmit) throw new Error('材料不完整或有未解决差异，不能提交复核。');
    next.step = 'signed';
    next.totalReviews++;
    next.supplementTasks = 0;
    event('submitted', '模拟经办人提交本版，创建 1 条复核任务。');
    const reviewer = '模拟复核人';
    const docs = state.docs.map((doc) => ({ ...doc }));
    next.signoffs = [
      ...state.signoffs,
      { version, reviewer, active: true, rules: RULESET, docIds: docs.map((doc) => doc.id), docs },
    ];
    event(action, reviewer + '签认第 ' + version + ' 版，复核任务已完成。');
  } else if (action === 'withdraw' && step === 'signed' && version === '03') {
    next.step = 'withdrawn';
    next.version = '04';
    next.docs = state.docs.filter((doc) => doc.id !== 'M08');
    next.signoffs = state.signoffs.map((s) => ({ ...s, active: false }));
    next.supplementTasks = 1;
    event(action, '撤下六月明细，03 版签认保留历史但不再适用。重开 1 条补件事项。');
  } else {
    throw new Error('当前版本不允许执行此操作。');
  }
  return next;
}
