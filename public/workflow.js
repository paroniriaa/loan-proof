import { btn, dual, esc, icon } from './ui.js';
import { detailHeader, documentTitle } from './details.js?v=3';
import { money, resolveCase } from './src/case.js';

// Build the overview from the original six files, independent of later edits in the demo.
export const initialCase = resolveCase([]);

// Describe what each tool or review check does, with a case example and its limits.
function terms(en) {
  // Keep the tool keys stable while translating the explanations.
  const t = dual(en);
  // Convert integer fen to millions of yuan in English or units of ten thousand yuan in Chinese.
  const amount = (fen) =>
    en ? 'CNY ' + (fen / 100_000_000).toLocaleString('en-US') + ' million' : money(fen) + ' 万元';
  // Use the initial audit for the submitted principal, the reconstruction and their difference.
  const { declared, calculated, gap } = initialCase.result;
  return {
    trace_drawdown: {
      title: t('追查放款流水', 'Trace a disbursement'),
      purpose: t(
        '模型提供提款申请编号。系统在当前材料中找出带有同一编号的记录，列出原文和位置，供经办人核对实际放款金额及结算日。',
        'The model supplies a drawdown request ID. The tool finds matching lines in the current files and shows where to check the amount and settlement date.',
      ),
      example: t(
        '查 R-629，最初只能找到 M06 提款申请书。补入回单后，才能在 M07 看到 6 月 30 日结算的 500 万元放款。',
        'R-629 initially appears only in the request (M06). Once the receipt (M07) is added, it confirms a CNY 5 million disbursement settled on June 30.',
      ),
      limit: t(
        '有提款申请，仍需银行凭证才能确认到账。',
        'A request alone cannot confirm that funds arrived.',
      ),
    },
    read_loan_document: {
      title: t('查阅贷款原件', 'Read a source document'),
      purpose: t(
        '模型指定材料编号，系统返回这份材料的原文摘录、页码或表格位置。经办人可以回到原文核对数字的含义。',
        'The model requests a file by ID. The tool returns the excerpt and its page or cell reference so a reviewer can check what a number represents.',
      ),
      example: t(
        '打开 M05，银行记录显示本息合计 530 万元。其中还本 500 万元、利息 30 万元，只有还本部分能抵减本金。',
        'M05 breaks a CNY 5.3 million payment into CNY 5 million in principal and CNY 300,000 in interest. Only the principal reduces the loan balance.',
      ),
      limit: t(
        '只能读取当前版本中的材料，已撤下的文件无法调取。',
        'The tool can only read files in the current version. Withdrawn files are out of scope.',
      ),
    },
    reconcile_principal: {
      title: t('逐笔重算本金', 'Recalculate outstanding principal'),
      purpose: t(
        '查证后，程序强制复算全部材料。从期初本金出发，加上当月实际放款，减去归还本金。重复流水只计一次，再与送审稿和银行期末数核对。',
        'After the lookup, the system checks all records. It adds settled draws to opening principal, subtracts principal repaid, counts each transaction once and checks the result against the draft and bank statement.',
      ),
      example: t(
        `初始材料中，期初 2,000 万元，放款 1,500 万元，还本 500 万元。凭证推算为 ${amount(calculated)}，与送审稿的 ${amount(declared)} 相差 ${amount(gap)}。`,
        `The initial records show CNY 20 million outstanding, CNY 15 million drawn and CNY 5 million repaid. The estimate of ${amount(calculated)} is ${amount(gap)} below the draft.`,
      ),
      limit: t(
        '由程序执行。模型可以解释结果，不能跳过或改写这次复算。',
        'The model can explain the calculation. It cannot skip it or change the result.',
      ),
    },
    canSubmit: {
      title: t('现在可以提交复核吗？', 'Can this version go to review?'),
      purpose: t(
        '经办人提交前，程序检查整月银行明细是否齐全、逐笔推算与送审稿及银行期末数是否一致、是否还有证据冲突。已有生效签认的版本不能重复提交。',
        'The system checks for a complete monthly statement, matching balances and no conflicting evidence. A version with an active sign-off cannot be submitted again.',
      ),
      example: t(
        '补入 M07 放款回单后，差额已经归零，但仍缺六月完整明细，提交会被拦下。补齐 M08 且核对一致后，才可提交人工复核。',
        'With receipt M07 the gap is zero, but the June statement is still missing. Submission stays blocked until M08 is added and the records reconcile.',
      ),
      limit: t(
        '可提交只表示可以交给复核人，仍需人工签认。',
        'Ready for review still requires a human sign-off.',
      ),
    },
    approvalValid: {
      title: t('原来的签认还有效吗？', 'Does the sign-off still apply?'),
      purpose: t(
        '签认只对复核人看过的那一版材料有效。系统会对照签认时的原文和规则版本。材料有改动、规则换版或核验未通过，都不能沿用原签认。',
        'A sign-off applies only to the version the reviewer saw. The system checks the current files and rules against that record. Changed documents, a new rule version or a failed check invalidate the sign-off.',
      ),
      example: t(
        '第 03 版签认后，撤下 M08 六月银行明细，材料进入第 04 版。即使本金金额没有变化，旧签认也只保留在历史里。',
        'Version 03 is signed. Removing the June statement (M08) creates version 04. Even if the balance stays the same, the old sign-off is kept only in the history.',
      ),
      limit: t(
        '演示仅模拟内部复核，不会触发授信或放款。',
        'This simulated review cannot authorize credit or release funds.',
      ),
    },
  };
}

// Give each sample file a stable button ID to restore focus when the dialog closes.
export function fileButtons(en) {
  return `<div class="file-shortcuts">${initialCase.state.docs
    // Give each shortcut the ID needed to select the same file in the document browser.
    .map((doc) =>
      btn(
        'sample',
        `<code>${esc(doc.id)}</code><span>${esc(documentTitle(doc, en))}</span>${icon('chevron')}`,
        'file-shortcut',
        `id="file-${doc.id}" data-id="${doc.id}" aria-haspopup="dialog"`,
      ),
    )
    .join('')}</div>`;
}

// Render the selected term keys as buttons that open their definitions.
export function termButtons(keys, en) {
  // Look up the localized title of each key for the button's accessible name.
  const entries = terms(en);
  return `<div class="term-shortcuts">${keys
    // Pass the glossary key through unchanged when translating the button label.
    .map((key) =>
      btn(
        'explain',
        `<code>${key}</code><span aria-hidden="true">i</span>`,
        'term-shortcut',
        `id="term-${key}" data-id="${key}" aria-haspopup="dialog" aria-label="${key} · ${esc(entries[key].title)}"`,
      ),
    )
    .join('')}</div>`;
}

// Build a definition dialog only for keys owned by the term table.
export function explain(key, en) {
  // Use the requested language for both the shared labels and the term lookup.
  const t = dual(en);
  // Build the localized glossary using amounts from the initial audit.
  const entries = terms(en);
  if (!Object.hasOwn(entries, key)) throw Error('Unknown workflow term');
  // Separate the definition, case example and limitation so readers can compare them.
  const { title, purpose, example, limit } = entries[key];
  // Group the two review decisions under a status heading and the other entries under tools.
  const status = key === 'canSubmit' || key === 'approvalValid';
  // Choose the dialog heading without renaming the underlying tool or status key.
  const heading = status ? t('复核状态', 'Review status') : t('工具说明', 'Tool guide');
  return `${detailHeader(heading, en)}
    <article class="definition">
      <code>${key}</code>
      <h3>${esc(title)}</h3>
      <p>${esc(purpose)}</p>
      <div class="example"><b>${t('以这笔贷款为例', 'In this example')}</b><p>${esc(example)}</p></div>
      <p class="limit">${icon('shield')}${esc(limit)}</p>
    </article>`;
}
