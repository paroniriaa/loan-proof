import { money, inputFor, QUESTION, RULES } from './src/case.js';

// Map each HTML delimiter to its entity before inserting records into the dialog.
const esc = (v) =>
  String(v ?? '').replace(
    /[&<>"']/g,
    // Replace each HTML metacharacter before highlighting fields in the original extract.
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
// Draw a decorative icon from the path supplied by the dialog control.
const icon = (d) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
// Route dialog controls through the same data-action handler as the rest of the page.
const btn = (action, text, cls = 'plain', extra = '') =>
  `<button type="button" class="${cls}" data-action="${action}" ${extra}>${text}</button>`;
// Display a short escaped status with optional warning colors.
const badge = (text, warn = false) =>
  `<span class="chip${warn ? ' warn' : ''}">${esc(text)}</span>`;
// Format trace objects for inspection and escape their contents before display.
const json = (data) => `<pre>${esc(JSON.stringify(data, null, 2))}</pre>`;
// Keep service notes and other dynamic text inside a plain paragraph.
const info = (text) => `<p class="info">${esc(text)}</p>`;
// Escape the source first, then highlight dates, amounts and reference IDs in the excerpt.
const original = (d) =>
  `<div class="original" lang="zh-CN">${esc(d.text).replace(
    /(\d{4}-\d\d-\d\d|[\d,]+(?:\.\d+)? (?:万)?元|[RTP]-\d+)/g,
    '<mark>$1</mark>',
  )}</div>`;
// Map known source titles to English while keeping the underlying records in Chinese.
const titles = {
  项目融资送审稿: 'Submission draft',
  融资台账: 'Financing ledger',
  五月银行贷款明细: 'May loan statement',
  银行放款回单: 'Disbursement receipt',
  银行还本付息明细: 'Repayment breakdown',
  提款申请书: 'Drawdown request',
  六月银行贷款明细: 'June loan statement',
};
// Use the original title if the requested translation is unavailable.
export function documentTitle(d, en) {
  return en ? titles[d.title] || d.title : d.title;
}

// Connect the dialog's accessible name to its heading and provide the shared close action.
export function detailHeader(heading, en) {
  return `<div class="section-header"><h2 id="dialogTitle">${esc(heading)}</h2>
    ${btn('close', icon('M5 5l14 14M19 5 5 19') + (en ? ' Back' : ' 返回'))}</div>`;
}
// Translate the entry types used in the transaction breakdown.
const labels = {
  期初本金: 'Opening balance',
  放款本金: 'Drawdown',
  归还本金: 'Repayment',
  提款申请: 'Draw request',
};
// Match recurring audit reasons to their English explanations.
const reasons = {
  '五月末银行明细，作为六月期初。': 'May closing principal carried forward.',
  '只减还本分项，利息不冲减本金。': 'Deduct principal only. Exclude interest.',
  '按六月银行结算日计入。': 'Settled in June.',
  '结算日在六月末之后，不计入六月。': 'Settled after June 30.',
  '期初以前的交易，不重复计入。': 'Already reflected in the opening balance.',
  '同一银行流水只计一次。': 'Count this transaction only once.',
  '流水信息冲突，暂停复核。': 'Conflicting details. Review on hold.',
  '申请日不能证明实际放款。': 'A request does not prove disbursement.',
  '银行明细与回单对应，已计一次。': 'Matches the receipt. Already counted.',
  '银行明细与回单未核平，暂停复核。': 'Statement and receipt do not reconcile.',
};
// Use audit codes for general issue messages when a more specific reference is unavailable.
const issues = {
  statement: 'Both pages of the June statement, including closing principal, are required.',
  gap: 'The submitted amount differs from the reconstruction.',
  activity: 'June activity in the ledger differs from the bank records.',
  receipt: 'A bank receipt is missing.',
  crossPeriod: 'Settlement outside June. Check the ledger.',
  openingMismatch: 'June opening and May closing balances differ.',
  bankMismatch: 'The closing balance differs from the reconstruction.',
  invalidated: 'The earlier sign-off no longer applies.',
  ledger: 'Check the financing ledger.',
  claim: 'Check the submission draft.',
  opening: 'Check the opening balance.',
  coverage: 'Check the full statement period and page count.',
  duplicate: 'Duplicate or conflicting records.',
  conflict: 'Bank records do not match.',
  split: 'Check the split between principal and interest.',
  amount: 'Check the amount and unit.',
  date: 'Check the date.',
  scope: 'Check the borrower, contract, facility and currency.',
  format: 'Unrecognized source format.',
  transaction: 'Check the transaction record.',
  link: 'Check the link between the request and the disbursement.',
};
// Preserve case-specific identifiers and dates when localizing audit issues.
function issueText(issue) {
  if (issue.code === 'receipt') {
    // Extract the request ID so the reviewer can trace the missing receipt.
    const ref = issue.message.match(/R-\d+/)?.[0];
    if (ref) return `Missing bank receipt for request ${ref}.`;
  }
  if (issue.code === 'crossPeriod') {
    // Keep the transaction ID and settlement date together to explain the cutoff.
    const entry = issue.message.match(/([A-Z]+-\d+) 于 (\d{4}-\d\d-\d\d)/);
    if (entry) return `${entry[1]} settled on ${entry[2]} and is excluded from June.`;
  }
  return issues[issue.code] || issue.code;
}
// Describe each workflow action in English using its original version number.
function eventText(event) {
  // Distinguish independent samples from the default six-file starting point.
  const initial = {
    B1: 'Separate sample with a July settlement.',
    C1: 'Separate sample with CNY 4.8 million disbursed in June.',
  };
  return (
    {
      start: initial[event.version] || 'Received six documents and created a draft.',
      addReceipt: 'Added receipt T-630. The full June statement is still required.',
      blocked: 'Submission blocked. Draft kept. No review task created or request sent.',
      addStatement: 'Added the June statement and reconciled each transaction.',
      submitted: 'Simulated submission created one review task.',
      sign: `The simulated reviewer signed off on version ${event.version} and closed the task.`,
      withdraw:
        'Removed the June statement. Version 03 sign-off is historical. Reopened one request.',
    }[event.type] || event.type
  );
}

// Surface clear contradictions without changing the recorded answer or the gate.
export function warning(answer, result, en = false, side = 'direct') {
  if (!answer || !result) return '';
  // A conditional ("待六月明细完整，可提交") is not a claim about the current file.
  // Remove thousands separators, split the reply into sentences and skip conditional claims.
  const assertions = answer
    .replace(/[,，](?=\d{3})/g, '')
    .split(/(?<=[。；;!?！？])|(?<=\.)\s+/)
    .filter(
      // Skip conditional wording such as a promise to submit once the file is complete.
      (s) =>
        !/(?:若|假如|如果|只要|待补齐|待六月|待6月|待整月|除非|\b(?:if|once|unless)\b)/i.test(s),
    )
    .join('。');
  // Use a compact copy for patterns that ignore spaces, retaining word breaks in assertions.
  const a = assertions.replace(/\s/g, '');
  // Collect only contradictions found against the audit for the current version.
  const flags = [];
  // Match missing and complete statements separately so a negative phrase takes precedence.
  const missing =
    /(?:缺(?:少|失|件)?|未提供|未收到|没有|(?<!无)需补)[^。；]{0,9}(?:六月|6月|整月|全月)[^。；]{0,6}明细|明细不完整|(?:missing|lacks?|without|no)(?:the|a)?(?:full|complete)?june(?:loan|bank)*statement|junestatement(?:is)?(?:missing|incomplete)/i;
  // Only an explicit statement of completeness can contradict a missing monthly statement.
  const full =
    /(?:六月|6月|整月)[^。；]{0,5}明细(?:完整|已齐|齐全)|junestatement(?:is)?(?:complete|present|available)/i;
  if (result.coverage && missing.test(a))
    flags.push(en ? 'The full June statement is present' : '当前有完整六月明细');
  if (result.coverage === false && full.test(a) && !missing.test(a))
    flags.push(en ? 'The full June statement is missing' : '当前缺六月完整明细');
  // Prefer the calculated amount over a number quoted from the submission.
  const cn =
    a.match(
      /(?:推算(?:的)?(?:期末)?(?:未偿本金|本金余额|本金|余额)?|计算本金|计算金额)(?:为|是|约|[:：])?(?:人民币)?(\d+(?:\.\d+)?)万/,
    ) ||
    a.match(
      /(?:^|[。；，,]|计算得出)(?:未偿本金|本金余额)(?:为|是|约|[:：])?(?:人民币)?(\d+(?:\.\d+)?)万/,
    );
  // Keep the English amount and unit together so millions can be converted correctly.
  const english = assertions.match(
    /(?:reconstructed|calculated|estimated|reviewed)(?:\s+(?:principal|balance|outstanding)){0,3}\s*(?:is|of|=|:)?\s*(?:CNY|RMB|¥)?\s*(\d+(?:\.\d+)?)\s*(million|mn|m\b|万元|×\s*10000|ten[- ]thousand)/i,
  );
  // Normalize to ten thousand yuan before rounding to fen for comparison with the audit.
  const value = cn ? +cn[1] : english ? +english[1] * (/^m/i.test(english[2]) ? 100 : 1) : null;
  if (value !== null && result.calculated != null && Math.round(value * 1e6) !== result.calculated)
    flags.push(
      en
        ? `Reconstructed principal is ${money(result.calculated)} × CNY 10,000`
        : `凭证推算为 ${money(result.calculated)} 万元`,
    );
  // A misstated principal already explains the associated gap. Otherwise
  // check explicit differences, including short replies in the requested unit.
  else if (result.gap != null) {
    // Read the stated difference and its unit before comparing the absolute gap in fen.
    const gap = assertions.match(
      /(?:差额|差异|\bgap\b|\bdifference\b)\s*(?:为|是|is|of|[:：=])?\s*(\d+(?:\.\d+)?)\s*(万元?|×\s*(?:CNY\s*)?10000|CNY\s*10000|million\b|mn\b|m\b|(?=[。；，,;!?]|[.](?:\s|。|$)|$))/i,
    );
    if (gap && Math.round(+gap[1] * (/^m/i.test(gap[2]) ? 1e8 : 1e6)) !== Math.abs(result.gap))
      flags.push(
        en
          ? `The verified gap is ${money(result.gap)} × CNY 10,000`
          : `凭证与送审稿差额为 ${money(result.gap)} 万元`,
      );
  }
  // Flag an explicit claim of permission when the evidence fails the eligibility check.
  const wronglyAllowed =
    (result.eligible ?? result.canSubmit) === false &&
    /(?:^|[。；，,.;:!])(?:(?:可以|可|允许)提交|(?:it|this|thecase)?(?:canbesubmitted|eligibleforsubmission|readyforreview)|submissionisallowed|reviewmayproceed)/i.test(
      a,
    );
  // Flag a refusal only if the current version actually permits submission.
  const wronglyBlocked =
    result.canSubmit === true &&
    /(?:^|[。；，,.;:!])(?:(?:暂时?|当前)?(?:不能|不可|无法|禁止)提交|(?:it|this|thecase)?cannotbesubmitted|submissionisblocked|reviewcannotproceed)/i.test(
      a,
    );
  // Check for a missing draw receipt before correcting a reference to a repayment.
  const missingDraw = result.issues?.find((i) => i.code === 'receipt');
  if (
    missingDraw &&
    /(?:missing|lack(?:s|of)?|without|no)(?:the|a)?(?:bank)?repayment(?:receipt|record|proof|slip)|缺(?:少|失)?(?:银行)?还款(?:回单|记录|凭证)/i.test(
      a,
    )
  ) {
    // Retain the request ID when explaining which kind of receipt is missing.
    const ref = missingDraw.message.match(/R-\d+/)?.[0] || '';
    flags.push(
      en
        ? `The missing receipt is for the disbursement ${ref}`
        : `缺少的是申请 ${ref} 对应的放款回单`,
    );
  }
  if (!flags.length && !wronglyAllowed && !wronglyBlocked) return '';
  // Reserve the direct-answer warning for the side that had no verification tools.
  const direct = side === 'direct';
  if (direct) flags.push(en ? 'The original model answer is incorrect' : '模型原答有误');
  if (wronglyAllowed)
    flags.push(en ? 'Submission is blocked under the current rules' : '当前规则禁止提交');
  if (wronglyBlocked)
    flags.push(en ? 'The rules allow submission for review' : '当前规则允许提交复核');
  // Choose an introduction appropriate to the answer's source and the interface language.
  const lead = direct
    ? en
      ? 'Depending on the model’s capabilities, the absence of an AI Harness may cause the original answer to diverge from the established rules'
      : '根据模型智能程度，原答与既定规则有可能因为AI Harness的缺失而存在差异'
    : en
      ? 'The original answer conflicts with the rules'
      : '原答与规则存在差异';
  // Combine all corrections in a separate note and leave the recorded reply untouched.
  const note = en
    ? `${lead} · ${flags.join('. ')}. Rely on the evidence and the rules.`
    : `${lead} · ${flags.join('，')}。以凭证及规则为准。`;
  return `<p class="info" style="color:var(--amber)">${esc(note)}</p>`;
}

// Build a dialog from the current case, selected view and any verified run or live events.
export function renderDetails({ tab, cursor, state, result, run, source, local, en, events = [] }) {
  // Translate the interface independently of the language used for the records.
  const tr = (zh, eng) => (en ? eng : zh);
  // Escape the localized document title before composing a tab or evidence card.
  const title = (d) => esc(documentTitle(d, en));
  // Translate page, line and worksheet references while preserving their coordinates.
  const location = (d) =>
    esc(
      en
        ? d.locator
            .replace('借款明细', 'Loan details')
            .replace('交易及期末栏', 'activity and closing balance')
            .replace(/第 ([\d–]+) 页/g, 'p. $1')
            .replace(/第 ([\d–]+) 行/g, 'line $1')
        : d.locator,
    );
  // Show the original event message or its English counterpart as text.
  const event = (e) => esc(en ? eventText(e) : e.message);
  // Carry the source ID back to the document browser and mark the selected tab.
  const documentButton = (d, label, cls) =>
    btn(
      'doc',
      label,
      cls,
      `data-id="${esc(d.id)}"` + (cls === 'active' ? ' aria-current="true"' : ''),
    );
  // Give known tools readable names and keep unfamiliar identifiers visible.
  const toolName = (name) =>
    ({
      trace_drawdown: tr('追查放款流水', 'Trace disbursement'),
      read_loan_document: tr('查阅贷款原件', 'Read source document'),
      reconcile_principal: tr('逐笔重算本金', 'Recalculate principal'),
    })[name] || name;
  // Both paths share the current document count displayed in the browser and log.
  const n = state.docs.length;

  // Browse the original excerpts available in this version of the case.
  function docs() {
    // Fall back to the first file when an earlier selection is absent from this version.
    const selected = state.docs.find((d) => d.id === cursor) || state.docs[0];
    // Build one button per current document and mark the selected object by identity.
    const buttons = state.docs
      .map((d) => documentButton(d, esc(d.id) + ' ' + title(d), selected === d ? 'active' : ''))
      .join('');
    return `<div class="card"><div class="tabs">${buttons}</div>
      <h3>${title(selected)}</h3>
      <p class="info">${location(selected)} · ${tr('虚构原件摘录', 'Synthetic source excerpt in Chinese')}</p>
      ${original(selected)}
      ${info(tr(`两路核验使用同一版的全部 ${n} 份原文。`, `Both paths use the same ${n} source documents.`))}
    </div>`;
  }

  // Link each counted or excluded entry to its source alongside the audit and model reply.
  function evidence() {
    // Prefer the file behind a cutoff issue. Otherwise feature the last document in the set.
    const priority = result.issues.find((i) => i.code === 'crossPeriod')?.docId;
    // Prefer the cross-period source when present, falling back to the last current document.
    const doc = state.docs.find((t) => t.id === priority) || state.docs.at(-1);
    // Keep every audit entry visible, including transactions excluded from the balance.
    const entries = result.entries
      // Turn one entry into a source link, a reason and the amount counted toward principal.
      .map((e) => {
        // Extract any linked transaction ID so the translated reason can cite its settlement.
        const link = e.reason.match(/关联流水 ([A-Z]+-\d+)/);
        // Use the linked ID when present and fall back to a known reason or the original text.
        const reason = tr(
          e.reason,
          link ? `Use the settlement date on ${link[1]}.` : reasons[e.reason] || e.reason,
        );
        // Format signed changes in ten thousand yuan and label excluded entries explicitly.
        const value = e.included
          ? (e.signedAmount < 0 ? '− ' : '') + money(Math.abs(e.signedAmount))
          : tr('不计入', 'Excluded');
        return `<div class="row${e.included ? '' : ' flag'}">
        ${documentButton({ id: e.docId }, esc(tr(e.label, labels[e.label] || e.label)), 'source-link')}
        <small>${esc([e.docId, e.ref, reason].filter(Boolean).join(' · '))}</small><b class="num">${esc(value)}</b>
      </div>`;
      })
      .join('');
    // Collect the localized issues, falling back to a reconciliation summary if none remain.
    const explanation =
      result.issues.map((i) => (en ? issueText(i) : i.message)).join(' ') ||
      tr('凭证、覆盖期和期末余额一致。', 'Receipts, statement period and closing balance agree.');
    // An inactive sign-off explains why a previous version still appears in history.
    const removed = state.signoffs.some((s) => !s.active);
    // List tool names in execution order as the link to the full log.
    const trail = run.harness.trace.map((t) => esc(t.name)).join(' → ');
    return `<div class="evidence-grid">
      <div class="card"><div class="between"><h3>${tr('逐笔核对', 'Transactions')}</h3><small>${tr('人民币万元', 'CNY × 10,000')}</small></div>
        ${entries}<div class="row"><b>${tr('六月末推算本金', 'June closing estimate')}</b><b>${money(result.calculated)}</b></div>
      </div>
      <div class="card"><h3>${tr('本步关键依据', 'Key evidence')}</h3>
        ${removed ? info(tr('六月整月明细已撤下。上次签认只适用于历史版本。', 'The June statement was removed. The prior sign-off only covers the earlier version.')) : ''}
        <b>${title(doc)}</b><p class="info">${esc(doc.id)} · ${location(doc)}</p>
        ${original(doc)}
        ${btn('docs', tr('浏览全部原件', 'Browse all documents') + icon('M3 12h17m-7-7 7 7-7 7'), 'link')}
      </div></div>
      <div class="card"><h3>${tr('核验记录', 'Review details')}</h3>
        <div class="row"><b>${tr('调用后原答', 'Model reply')}</b><span>${esc(run.harness.answer)}</span></div>
        ${warning(run.harness.answer, result, en, 'harness')}
        <div class="row"><b>${tr('检查依据', 'Checks')}</b><span>${esc(explanation)}</span></div>
        <div class="row"><b>${tr('控制流转', 'Latest action')}</b><span>${event(state.events.at(-1))}</span></div>
        <div class="row"><b>${tr('调用日志', 'Trace')}</b>${btn('logs', trail || tr('查看日志', 'View log'), 'link')}</div>
      </div>`;
  }

  // Separate current task counts from the evidence preserved with each sign-off.
  function history() {
    // Number workflow events in order and retain the case version on each row.
    const records = state.events
      .map(
        // Keep event numbers distinct from version numbers, which may repeat after a blocked action.
        (e, i) => `<div class="record"><b>${String(i + 1).padStart(2, '0')} · v${esc(e.version)}</b>
      <div>${event(e)}</div></div>`,
      )
      .join('');
    // Show open reviews and evidence requests separately from all reviews ever created.
    const counts = tr(
      `待复核 ${state.reviewTasks} 条 · 待补件 ${state.supplementTasks} 条 · 累计创建复核任务 ${state.totalReviews} 条`,
      `Open reviews ${state.reviewTasks} · Missing document requests ${state.supplementTasks} · Reviews created ${state.totalReviews}`,
    );
    // Build an expandable record for each sign-off and its saved evidence.
    const signatures = state.signoffs
      // Render the files stored with this signature so withdrawn sources remain available here.
      .map((s) => {
        // A sign-off is current only if both the saved record and the present audit agree.
        const status =
          s.active && result.signed
            ? tr('签认有效', 'Valid sign-off')
            : tr('仅保留历史', 'Historical only');
        // Translate the simulated role while preserving any other reviewer name.
        const reviewer = en && s.reviewer === '模拟复核人' ? 'Simulated reviewer' : s.reviewer;
        // Read each document below from the signed snapshot, even if it has since been withdrawn.
        return `<details><summary>v${esc(s.version)} · ${esc(reviewer)} · ${status}</summary>
        <p>${esc(s.docIds.join(' / '))}</p><p>${tr('核验规则', 'Ruleset')} ${esc(s.rules)}</p>
        ${s.docs.map((d) => `<b>${esc(d.id)} · ${title(d)}</b>${original(d)}`).join('')}
      </details>`;
      })
      .join('');
    return `<div class="card"><h3>${tr('本次操作', 'Session history')}</h3>
        ${records}${info(counts)}${signatures}
      </div>
      <div class="card"><h3>${tr('独立测试样本', 'Separate test cases')}</h3>
        ${info(tr('切换后用新样本重新开始，主线记录不会带入。', 'Switching cases starts a new history.'))}
        <div class="inline">${btn('partial', tr('改看 480 万放款', 'CNY 4.8m disbursement'))}
        ${btn('july', tr('改看七月结算', 'July settlement'))}</div>
      </div>`;
  }

  // Summarize model and tool activity in arrival order when live events are available.
  function timeline() {
    if (!events.length) return '';
    // Map each request phase to the work in progress on that side of the comparison.
    const phase = {
      select: tr('选择工具', 'Select tool'),
      answer: tr('生成原答', 'Generate answer'),
      explain: tr('根据工具结果作答', 'Explain the results'),
    };
    // Build the log from all received events, independent of the main view's display queue.
    const rows = events
      // Render a timestamp and a short label for each recognized event.
      .map((e) => {
        // Pair the event's side with elapsed server time, using a dash for an absent timestamp.
        const side = e.side === 'direct' ? tr('直接问答', 'Direct') : tr('核验流程', 'Harness');
        // Format the server timestamp in seconds without applying the UI's presentation delay.
        const clock = Number.isFinite(e.ms) ? (e.ms / 1000).toFixed(2) + ' s' : '—';
        // Until both paths finish, progress metadata is safe to display. Even
        // a partial tool result or gate event could otherwise reveal the outcome.
        let label;
        switch (e.type) {
          case 'start':
            label = [tr('开始', 'Started'), e.provider, e.model].filter(Boolean).join(' · ');
            break;
          case 'request':
            label = side + ' · ' + (phase[e.phase] || tr('请求模型', 'Model request'));
            break;
          case 'tool-start':
            label = tr('开始调用', 'Tool started') + ' · ' + toolName(e.name);
            break;
          case 'tool-result':
            label = tr('工具返回', 'Tool response') + ' · ' + toolName(e.tool?.name);
            break;
          case 'answer':
            label = side + ' · ' + tr('收到答复', 'Reply received');
            break;
          case 'error':
            label = tr('本次请求中断，未生成完整记录。', 'Run interrupted. No complete record.');
            break;
          case 'done':
            label = tr('收到运行记录', 'Run record received');
            break;
          case 'gate': {
            label = tr('检查流转条件', 'Submission checks');
            if (run) {
              // Show the decision at inference time, giving a valid sign-off first priority.
              const status = e.approvalValid
                ? tr('签认有效', 'Signed off')
                : e.canSubmit
                  ? tr('可提交复核', 'Ready for review')
                  : e.eligible
                    ? tr('凭证一致', 'Evidence agrees')
                    : tr('暂不能提交复核', 'Submission blocked');
              label += ' · ' + status;
            }
            break;
          }
          default:
            return '';
        }
        return `<div class="record"><time>${clock}</time><div>${esc(label)}</div></div>`;
      })
      .join('');
    // Explain why a recorded gate can differ from the latest workflow state.
    const note =
      run && events.some((e) => e.type === 'gate')
        ? info(
            tr(
              '这里的流转检查对应模型运行当时的版本。尝试提交或签认只更新业务状态，不会再次请求模型。当前状态见操作记录。',
              'The submission check reflects the version at inference time. Attempts to submit or sign off update the case without calling the model. See History for the current status.',
            ),
          )
        : '';
    return `<h3>${tr('本轮事件', 'Run timeline')}</h3>${rows}${note}`;
  }

  // Expose progress while a run is pending and full inputs, calls and replies once verified.
  function logs() {
    if (!run) {
      // Find the initial event to identify an unfinished run without showing partial results.
      const start = events.find((e) => e.type === 'start');
      return `<div class="card"><div class="between"><h3>POST /api/live</h3>
        ${source ? badge(source) : ''}</div>
        ${info(
          tr(
            '本版尚无完整运行记录。两路核验均完成后显示工具返回和模型原答。',
            'No complete run yet. Tool results and unedited replies appear once both paths finish.',
          ),
        )}
        ${start?.runId ? info(tr('运行编号 ', 'Run ID ') + start.runId) : ''}${timeline()}</div>`;
    }
    // Show the recorded start time using the reader's locale.
    const date = new Date(run.at).toLocaleString(en ? 'en-GB' : 'zh-CN', { hour12: false });
    // Label each call by origin and open the first trace entry for inspection.
    const calls = run.harness.trace
      .map(
        // Open just the first invocation so the remaining payloads can be inspected on demand.
        (t, i) => `<details${i === 0 ? ' open' : ''}><summary>
      ${badge(t.source === 'model' ? tr('模型选择', 'Model choice') : tr('程序强制', 'Required check'))}
      ${esc(toolName(t.name))} <small>${esc(t.name)} · ${t.ok ? tr('已返回', 'Returned') : tr('拒绝', 'Rejected')}</small>
      </summary>${json(t)}</details>`,
      )
      .join('');
    // Present both replies in a fixed order with their own warnings and request metrics.
    const answers = ['direct', 'harness']
      // Keep each path's answer and call statistics together.
      .map((s) => {
        // Use the path key to select the stored reply and its localized heading.
        const record = run[s];
        // Identify which path produced the quoted answer even when both replies match.
        const heading =
          s === 'direct' ? tr('直接问模型', 'Direct') : tr('使用工具后', 'With tools');
        return `<h3>${heading} · ${tr('模型原答', 'Unedited reply')}</h3><p>${esc(record.answer)}</p>
        ${warning(record.answer, result, en, s)}
        <details><summary>${tr('请求耗时与 token 统计', 'Latency and tokens')} · ${record.calls.length}
          ${tr('次请求', record.calls.length === 1 ? 'request' : 'requests')}</summary>${json(record.calls)}</details>`;
      })
      .join('');
    return `<div class="card"><div class="between"><h3>${esc(run.model)}</h3>${badge(source)}</div>
      <p class="info">${esc(run.provider)} · ${esc(date)} · ${tr('原始运行耗时', 'Run time')} ${(run.elapsed / 1000).toFixed(2)} s</p>
      <p class="info">${tr('运行编号', 'Run ID')} ${esc(run.runId)}<br>
        ${tr('共同输入', 'Shared input')} SHA-256 ${esc(run.inputHash)}</p>
      <details><summary>${tr(`共同问题、规则和 ${n} 份原文`, `Shared question, rules and ${n} original documents`)}</summary>
        <div class="original" lang="zh-CN">${esc(inputFor(state))}</div></details>
      ${timeline()}
      <h3>${tr('工具调用与返回', 'Tool calls and results')}</h3>${calls}
      ${info(
        tr(
          '模型可查流水和原件。程序独立复算并检查提交条件，签认由模拟复核人完成。原答可能有误。原始日志保留运行时的语言。',
          'The model can look up transactions and documents. Code checks the balance and submission rules. A simulated reviewer signs off. Replies can be wrong. Raw data and replies retain their original language.',
        ),
      )}
      ${answers}</div>`;
  }

  // Explain the common input and the difference between live inference and manual playback.
  function sourceInfo() {
    // Identify the endpoint serving live requests for this deployment.
    const service = local ? tr('本机 Node 服务', 'Local Node server') : 'Cloudflare Worker';
    // Preserve the exact Chinese question and rules even in the English view.
    const prompt = `<p class="info" lang="zh-CN">${esc(QUESTION)}</p><p lang="zh-CN">${esc(RULES)}</p>`;
    // Offer an English explanation with the original prompt available for inspection.
    const english = `<p class="info">What principal did Project Company A owe on Loan A at the close of June 30, 2026? Explain the gap from the submitted amount and whether review can proceed.</p>
      <p>Use units of CNY 10,000. Start from the May closing balance. Add June disbursements and deduct principal repayments, using bank settlement dates. Exclude interest, requests and duplicate transactions. The ledger and draft are not bank records. Review requires the full June statement, no conflicts and matching submitted, reconstructed and bank balances. Until then, report an estimate. Sign-off applies only to the reviewed version.</p>
      <details><summary>Original question and rules in Chinese</summary>${prompt}</details>`;
    // Let the reader load a saved comparison without triggering a model call.
    const replay = btn('replay', tr('回放实测记录', 'Play a recorded run'));
    return `<div class="card">
      <div class="between"><h3>${tr('同一模型与材料，两种核验方式', 'One model, the same documents, two paths')}</h3>
      ${source ? badge(source) : ''}</div>
      ${run ? info([run.provider, run.model].join(' · ')) : ''}
      ${en ? english : prompt}
      ${info(
        tr(
          '直接问答只读问题、规则和合成原文。核验流程另有工具使用指令、只读查询和独立复算。主卡按程序规则展示结果。切换语言不会改写已有的模型答复。',
          'Both paths receive the same question, rules and synthetic documents. The harness adds tool instructions, read-only lookups and an independent recalculation. Program rules determine the card. Switching languages preserves existing replies.',
        ),
      )}
      ${info(
        service +
          ' · ' +
          tr(
            '每次启动在线核验都会通过 POST /api/live 发起新的模型请求。只处理预设案例，不接收个人文件。模拟签认仅限本次会话。',
            'Each live comparison makes new model calls via POST /api/live. Only built-in cases are accepted. Simulated sign-offs last for this session.',
          ),
      )}
      ${info(tr('手动回放展示已保存的实测记录，不发起在线推理。', 'Manual playback shows a recorded run without making model calls.'))}
      <div class="inline">${replay}${btn('logs', tr('查看调用日志', 'View run log'), 'link')}</div></div>`;
  }

  // Pair tab labels with renderers. Evidence and history require a completed run.
  const tabs = {
    ...(run ? { evidence: [tr('核验依据', 'Evidence'), evidence] } : {}),
    docs: [tr('原始材料', 'Documents'), docs],
    logs: [tr('调用日志', 'Run log'), logs],
    ...(run ? { history: [tr('操作记录', 'History'), history] } : {}),
    source: [tr('模型与规则', 'Model & rules'), sourceInfo],
  };
  // Use the document view when the requested tab is unavailable in this session.
  const active = Object.hasOwn(tabs, tab) ? tab : 'docs';
  // Read the heading and renderer from the same entry to keep them in sync.
  const [heading, view] = tabs[active];
  // Build navigation from the available views and mark only the active one as current.
  const buttons = Object.entries(tabs)
    .map(([key, [label]]) =>
      btn(key, label, key === active ? 'active' : '', key === active ? 'aria-current="page"' : ''),
    )
    .join('');
  // Use a question as the evidence heading while keeping the tab label short.
  const dialogTitle =
    active === 'evidence' ? tr('这笔余额是怎么算的？', 'How was this calculated?') : heading;
  return `${detailHeader(dialogTitle, en)}
    <nav class="evidence-tabs" aria-label="${tr('核验详情', 'Review details')}">${buttons}</nav>${view()}`;
}
