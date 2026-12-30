import { DOCUMENTS } from './materials.js';

// One explicitly scoped exercise, not a parser for arbitrary bank statements.
// A sign-off is valid only under the rule version recorded at signing.
const RULESET = 'principal-cny-v1';
// Require the same borrower, contract, tranche and currency on every piece of evidence.
const SCOPE = '借款人 甲项目公司｜合同 贷款 A｜分项 01｜币种 人民币';
// The prior month's closing statement is the only accepted source for opening principal.
const OPEN = '2026-05-31';
// Include settlements on the first day of June.
const FROM = '2026-06-01';
// Use the last day of June for both the settlement cutoff and the reporting date.
const TO = '2026-06-30';
// Start every scenario with the same six sources before adding bank confirmations.
const BASE = ['M01', 'M02', 'M03', 'M04', 'M05', 'M06'];

// Separate recoverable evidence problems from programming errors that must propagate.
class EvidenceError extends Error {
  // Keep a stable issue code alongside the explanation shown to the reviewer.
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// Stop processing this piece of evidence as soon as a required condition fails.
function requireEvidence(ok, code, message) {
  if (!ok) throw new EvidenceError(code, message);
}

// Require safe integer results to preserve precision down to one fen.
function exact(n) {
  requireEvidence(Number.isSafeInteger(n), 'amount', '金额超出本次可精确核算的范围。');
  return n;
}

// Parse decimal strings before doing any arithmetic. A 万元 has 1,000,000 fen.
export function parseFen(value) {
  // Validate thousands separators and capture the whole amount, fraction and unit.
  const parts = /^([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.([0-9]+))?\s*(万元|元)$/.exec(value);
  requireEvidence(parts, 'amount', '金额或单位无法识别，请核对原件。');
  // An omitted fraction contributes zero once the digits are padded to the unit's scale.
  const [, whole, fraction = '', unit] = parts;
  // One yuan has 100 fen. An amount quoted in ten-thousand-yuan units needs six decimal places.
  const places = unit === '元' ? 2 : 6;
  requireEvidence(fraction.length <= places, 'amount', '金额精度超过分，请核对原件。');
  return exact(Number(whole.replaceAll(',', '') + fraction.padEnd(places, '0')));
}

// Accept only real calendar dates that survive a round trip as YYYY-MM-DD.
function date(value) {
  // UTC midnight keeps the accounting day independent of the machine's time zone.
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

// Normalize one settlement into a signed principal change and preserve its source location.
function transaction(doc, line, split, page) {
  // A valid bank line identifies the transfer, settlement date, movement type and amount.
  const match =
    /^流水 ([A-Z]+-\d+)｜结算日 (\S+)｜(放款本金|归还本金|本息合计) ([^｜]+)(?:｜关联申请 ([A-Z]+-\d+))?$/.exec(
      line,
    );
  requireEvidence(match, 'transaction', '缺少流水号、结算日或可识别的本金金额。');
  // The optional application reference ties a settled draw back to the borrower's request.
  const [, ref, day, kind, raw, application] = match;
  // Draws increase outstanding debt. Repayments carry a negative sign.
  const draw = kind === '放款本金';
  // A combined payment initially holds the gross amount until its components reconcile.
  let amount = parseFen(raw);
  // A null interest component distinguishes a principal-only line from an explicit payment split.
  let interest = null;
  if (kind === '本息合计') {
    // A combined payment needs a second line that separates principal from interest.
    const breakdown = /^其中还本 ([^｜]+)｜利息 (.+)$/.exec(split || '');
    requireEvidence(breakdown, 'split', '缺还本付息分项，不能将本息合计视为本金。');
    // Keep only the principal component after verifying that the two components equal the total.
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

// Require both statement pages and the exact June reporting period before accepting coverage.
function statement(doc, lines) {
  // The opening line supplies the period boundaries and the bank's starting principal.
  const first = /^第 1 页 \/ 共 2 页｜期间 (\S+) 至 (\S+)｜期初本金 (.+)$/.exec(lines[0]);
  // The second-page marker also determines which page to cite for each transaction.
  const second = lines.indexOf('第 2 页 / 共 2 页');
  // The final line establishes the independently reported closing date and balance.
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
  // Keep statement entries separate so matching receipts count only once.
  const transactions = [];
  // Walk the activity between the opening and closing lines, skipping the page marker.
  for (let i = 1; i < lines.length - 1; i++) {
    if (i === second) continue;
    // Attach the page number before checking the settlement date.
    const tx = transaction(doc, lines[i], null, i < second ? 1 : 2);
    requireEvidence(inPeriod(tx), 'coverage', '六月银行明细中出现了本月以外的结算记录。');
    transactions.push(tx);
  }
  return { opening: parseFen(first[3]), closing: parseFen(last[2]), transactions, id: doc.id };
}

// The validated ISO date strings sort chronologically, with both cutoff dates included.
function inPeriod(tx) {
  return tx.date >= FROM && tx.date <= TO;
}

// Once references match, compare the settlement day, direction, principal and linked application.
function sameTransaction(a, b) {
  return (
    a.date === b.date && a.label === b.label && a.amount === b.amount && a.application === b.application
  );
}

// Classify the original text by format so a filename alone cannot determine its accounting role.
function readDocument(doc, facts) {
  // Check the first line against the loan scope before interpreting the remaining lines.
  const [header, ...lines] = doc.text.trim().split(/\r?\n/);
  requireEvidence(header === SCOPE, 'scope', '借款人、合同、分项或币种不符，此件不能用于本笔贷款。');
  // Preserve line breaks for payment breakdowns and two-page statements.
  const body = lines.join('\n');
  // Each successful match supplies the fields for exactly one of the six evidence categories.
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
    // Treat the bank's May closing figure as the positive opening entry for June.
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
    // Retain the application for tracing with zero principal movement pending settlement evidence.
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

// Collect usable facts and attach document-specific issues to the rest of the file.
function collect(docs, issue) {
  // Separate the reported figures, opening balance, requests, receipts and monthly statements.
  const facts = { claims: [], ledgers: [], openings: [], requests: [], receipts: [], statements: [] };
  // Track original text by document ID. A reused ID with different text is a conflict.
  const seen = new Map();
  // Inspect each distinct document once, continuing past recoverable evidence errors.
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
    // Convert only known evidence errors into review findings. Unexpected exceptions must surface.
    try {
      readDocument(doc, facts);
    } catch (err) {
      if (!(err instanceof EvidenceError)) throw err;
      issue(err.code, err.message, doc.id);
    }
  }
  return facts;
}

// A missing or ambiguous source cannot supply a unique balance for reconciliation.
function unique(rows, code, label, issue) {
  if (rows.length === 1) return rows[0];
  issue(code, rows.length ? label + '存在多个版本，请先核实。' : '缺少' + label + '。');
  return null;
}

// The receipts produce the independent reconstruction. The monthly statement
// corroborates every movement, so it can never increase the balance a second time.
function rollForward(facts, opening, issue, entries) {
  // Index settlement receipts by bank reference, independently of document IDs.
  const receipts = new Map();
  // Never resolve competing receipts by picking whichever was uploaded first.
  // Flag disputed references before adding any principal.
  const disputed = new Set();
  // Compare all receipts sharing a reference.
  for (const tx of facts.receipts) {
    // Compare the preceding receipt with the same reference, including its interest breakdown.
    const other = receipts.get(tx.ref);
    if (other && (!sameTransaction(tx, other) || other.interest !== tx.interest)) {
      disputed.add(tx.ref);
    }
    receipts.set(tx.ref, tx);
  }
  receipts.clear();
  if (opening) entries.push({ ...opening, included: true, reason: '五月末银行明细，作为六月期初。' });
  // Second pass records one inclusion or exclusion reason for each receipt.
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
      // Explain which side of the accounting window excluded the settlement.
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
    // Show why only the principal component of a split payment affects the balance.
    const reason = tx.interest !== null ? '只减还本分项，利息不冲减本金。' : '按六月银行结算日计入。';
    entries.push({ ...tx, included: true, reason });
  }

  // Check each application against its settlements without counting the request itself.
  for (const req of facts.requests) {
    // A July receipt can explain a June request without increasing June principal.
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
  // Check the reverse link as well. Every referenced application must exist in this file.
  for (const tx of receipts.values()) {
    if (tx.application && !facts.requests.some((req) => req.ref === tx.application)) {
      issue('link', '缺少关联提款申请 ' + tx.application + '。', tx.docId);
    }
  }

  // Return just the undisputed in-period receipts used to compute principal.
  const current = new Map([...receipts].filter(([, tx]) => inPeriod(tx)));
  if (!current.size) issue('receipt', '缺少本月银行交易凭证。');
  return current;
}

// Cross-check the opening balance and require a match in both directions for every June movement.
function matchStatement(month, opening, current, entries, issue) {
  if (opening && month.opening !== opening.amount)
    issue('openingMismatch', '六月期初与五月银行期末不符。', month.id);
  // Track bank references to catch repeated rows and omissions in either direction.
  const seen = new Set();
  // Include each statement line in the explanation while keeping it out of the running balance.
  for (const tx of month.transactions) {
    // Look up the independently counted receipt using the bank's transfer reference.
    const original = current.get(tx.ref);
    // A matching reference alone is insufficient if the date or accounting fields disagree.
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
  // Find receipts missing from the statement, even if the closing figures agree.
  for (const ref of current.keys()) {
    if (!seen.has(ref)) issue('conflict', '银行整月明细缺少流水 ' + ref + '。', month.id);
  }
}

// Store the small, public fixture itself with a sign-off so the original can
// still be inspected after withdrawal, even if the same document ID is reused.
function snapshot(docs) {
  // Check document order, IDs, labels, locators and full text against the signed copy.
  return JSON.stringify(docs.map((d) => [d.id, d.title, d.locator, d.text]));
}

// Reconstruct principal and derive review permissions for this evidence version.
export function audit(state) {
  // Issues explain blockers. Entries retain the reasoning for both counted and excluded movements.
  const issues = [],
    entries = [];
  // Keep machine-readable codes separate from display messages and optional source references.
  function issue(code, message, docId) {
    issues.push({ code, message, ...(docId ? { docId } : {}) });
  }
  // Parse the current document copies afresh so edits invalidate stale calculations.
  const facts = collect(state.docs, issue);
  // The submission supplies the principal the borrower wants reviewed.
  const claim = unique(facts.claims, 'claim', '送审稿', issue);
  // The ledger supplies a second stated balance and monthly activity for cross-checking.
  const ledger = unique(facts.ledgers, 'ledger', '融资台账', issue);
  // Carry forward exactly one prior bank closing balance.
  const opening = unique(facts.openings, 'opening', '五月末银行贷款明细', issue);
  // Use only the eligible settlement receipts to reconstruct the month's movements.
  const current = rollForward(facts, opening, issue, entries);
  // A single full-month statement is required to corroborate the independent calculation.
  const month = unique(facts.statements, 'statement', '六月完整银行贷款明细（两页及期末本金）', issue);
  if (month) matchStatement(month, opening, current, entries, issue);
  // Missing or ambiguous claim amounts remain unknown throughout the gap calculation.
  const declared = claim?.amount ?? null;
  // Read the bank's closing figure separately so a matching claim cannot substitute for it.
  const bankBalance = month?.closing ?? null;
  if (ledger && ledger.amount !== declared && claim)
    issue('ledger', '台账 D8 与送审稿未偿本金不一致。', ledger.id);
  // Leave the reconstructed principal unknown until the inputs permit an exact calculation.
  let calculated = null;
  try {
    // Aggregate one row per bank reference after resolving disputes and applying the date cutoff.
    const rows = [...current.values()];
    // Add only positive movements to the month's gross draw total.
    const drawn = rows.reduce((n, tx) => exact(n + Math.max(0, tx.signedAmount)), 0);
    // Turn negative principal movements into a positive repayment total for subtraction.
    const paid = rows.reduce((n, tx) => exact(n - Math.min(0, tx.signedAmount)), 0);
    // Conflicting receipts or an invalid split prevent a defensible reconstruction.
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
  // Subtract reconstructed principal from the claim only when the difference is safe.
  const gap =
    declared === null || calculated === null || !Number.isSafeInteger(declared - calculated)
      ? null
      : declared - calculated;
  if (gap !== null && gap !== 0) issue('gap', '送审稿与本期凭证推算金额不一致。', claim.id);
  if (month && calculated !== null && bankBalance !== calculated) {
    issue('bankMismatch', '逐笔推算与银行期末本金不一致。', month.id);
  }
  // A complete statement alone does not guarantee review eligibility.
  const coverage = Boolean(month);
  // Require matching balances and a clean evidence check before considering workflow permissions.
  const eligible = coverage && gap === 0 && bankBalance === calculated && issues.length === 0;
  // Keep previous sign-offs available for inspection after a document is withdrawn.
  const signoffs = state.signoffs ?? [];
  // Only a current active sign-off on the same evidence and rules can confirm this review.
  const signed =
    eligible &&
    state.step === 'signed' &&
    signoffs.some(
      // One active signature must pass every check on the same record.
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

// Give the case its own mutable copy while preserving the frozen source catalog.
function copyDocument(id) {
  return { ...DOCUMENTS[id] };
}

// Initialize a clean main case or a separate cross-period example with its own history.
function start(july) {
  // B1 identifies the July settlement example outside the numbered main workflow.
  const version = july ? 'B1' : '01';
  // Pair the July receipt with a full June statement that excludes that later draw.
  const ids = july ? [...BASE, 'M09', 'M10'] : BASE;
  return {
    step: july ? 'july' : 'initial',
    version,
    blocked: false,
    docs: ids.map(copyDocument),
    // The simulated review opens and closes within the signing step.
    reviewTasks: 0,
    // Count reviews ever created, including completed ones whose evidence was later withdrawn.
    totalReviews: 0,
    // Start with one outstanding request for supporting documents.
    supplementTasks: 1,
    // Each completed review retains its own rules and document snapshot.
    signoffs: [],
    // Begin a separate action history for this scenario.
    events: [
      {
        type: 'start',
        version,
        message: july ? '七月独立样本，与主线分开核验。' : '收到六份材料，建立核验草稿。',
      },
    ],
  };
}

// Every fresh action history starts from the six-document draft.
export function createCase() {
  return start(false);
}

// This is a local role simulation. A real submission service must authenticate
// the reviewer and recheck the stored version inside its own transaction.
// Apply one permitted action to a particular workflow step and evidence version.
export function transition(state, action) {
  if (action === 'reset') return createCase();
  if (action === 'july') return start(true);
  if (action === 'partial') {
    // Isolate the partial draw from both the main workflow and the July example.
    const example = start(false);
    // Keep the CNY 5 million request and reduce the settlement to CNY 4.8 million.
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

  // Check the workflow step and the evidence version together.
  const { step, version } = state;
  // An immediate retry of a completed action must not duplicate the event or create another task.
  const latest = state.events.at(-1)?.type;
  if (
    (action === 'trySubmit' && latest === 'blocked') ||
    (action === latest && ['addReceipt', 'addStatement', 'sign', 'withdraw'].includes(action))
  ) {
    return state;
  }

  // Copy the history before appending events and clear the previous blocked-screen flag.
  const next = { ...state, blocked: false, events: [...state.events] };
  // Tie each event to the version it produced.
  function event(type, message) {
    next.events.push({ type, version: next.version, message });
  }
  if (action === 'addReceipt' && step === 'initial' && version === '01') {
    next.step = 'receipt';
    next.version = '02';
    next.docs = [...state.docs, copyDocument('M07')];
    event(action, '补入放款回单 T-630，仍需六月整月明细。');
  } else if (action === 'trySubmit' && step === 'receipt' && version === '02') {
    // Recheck the receipt-only draft on submission and retain it without creating a review task.
    const result = audit(state);
    if (result.canSubmit) throw new Error('该版本无需模拟拦截。');
    next.blocked = true;
    next.supplementTasks = 1;
    event('blocked', '提交被拦截，保留草稿。新增复核任务 0 条，补件说明未发送。');
  } else if (action === 'addStatement' && step === 'receipt' && version === '02') {
    next.step = 'complete';
    next.version = '03';
    next.docs = [...state.docs, copyDocument('M08')];
    // Recalculate the outstanding evidence request after adding the complete June statement.
    next.supplementTasks = audit(next).canSubmit ? 0 : 1;
    event(action, '补入六月银行贷款明细，按流水核对并重算。');
  } else if (action === 'sign' && step === 'complete' && version === '03') {
    // Recheck eligibility immediately before creating the simulated review and sign-off.
    if (!audit(state).canSubmit) throw new Error('材料不完整或有未解决差异，不能提交复核。');
    next.step = 'signed';
    next.totalReviews++;
    next.supplementTasks = 0;
    event('submitted', '模拟经办人提交本版，创建 1 条复核任务。');
    // The reviewer label represents a demo role with no authenticated identity.
    const reviewer = '模拟复核人';
    // Copy every source into the sign-off so historical evidence survives later withdrawals.
    const docs = state.docs.map((doc) => ({ ...doc }));
    next.signoffs = [
      ...state.signoffs,
      // Preserve both the document IDs for display and the actual contents for version checks.
      { version, reviewer, active: true, rules: RULESET, docIds: docs.map((doc) => doc.id), docs },
    ];
    event(action, reviewer + '签认第 ' + version + ' 版，复核任务已完成。');
  } else if (action === 'withdraw' && step === 'signed' && version === '03') {
    next.step = 'withdrawn';
    next.version = '04';
    // Remove M08 from the active file so current-version lookups can no longer return it.
    next.docs = state.docs.filter((doc) => doc.id !== 'M08');
    // Preserve historical signatures while revoking their effect on the revised draft.
    next.signoffs = state.signoffs.map((s) => ({ ...s, active: false }));
    next.supplementTasks = 1;
    event(action, '撤下六月明细，03 版签认保留历史但不再适用。重开 1 条补件事项。');
  } else {
    throw new Error('当前版本不允许执行此操作。');
  }
  return next;
}
