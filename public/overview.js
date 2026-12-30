import { btn, dual, github, icon } from './ui.js';
import { cover } from './cover.js?v=3';
import { fileButtons, termButtons, initialCase } from './workflow.js';

// Build the shared navigation for both the overview and the live comparison.
export function header(en, demo) {
  // Use the demo state or a known section anchor to mark the current navigation link.
  const selected = demo
    ? 'demo'
    : ['workflow', 'stack'].includes(location.hash.slice(1))
      ? location.hash.slice(1)
      : 'home';
  // Translate the navigation and label the language switch with its destination.
  const t = dual(en);
  return `<a class="brand" href="#home"><img src="./mark.svg" alt="" width="35" height="35"><b>Loan Proof</b></a>
  <nav class="pages" aria-label="${t('主导航', 'Navigation')}">
    <a href="#home" ${selected === 'home' ? 'aria-current="page"' : ''}>${t('项目概览', 'Overview')}</a>
    <a href="#workflow" ${selected === 'workflow' ? 'aria-current="page"' : ''}>${t('核验流程', 'Workflow')}</a>
    <a href="#stack" ${selected === 'stack' ? 'aria-current="page"' : ''}>${t('技术栈', 'Tech stack')}</a>
    <a href="#demo" ${demo ? 'aria-current="page"' : ''}>${t('实时演示', 'Live demo')}</a>
  </nav>
  <div class="utilities">${btn('language', icon('globe') + t('EN', '中文'), 'locale', 'aria-label="' + t('Switch to English', '切换至中文') + '"')}
    <a href="${github}" target="_blank" rel="noreferrer">${icon('git')} GitHub ${icon('upRight')}</a>
  </div>`;
}
// Render the overview with a single workflow panel for the stage chosen in app.js.
export function overview(en, stage) {
  // Resolve both the static copy and the selected stage in the current language.
  const t = dual(en);
  // Each button uses its icon, title and role. Its index also selects the matching content below.
  const steps = [
    ['stack', t('整理材料', 'Source files'), t('输入', 'Input')],
    ['search', t('追查凭证', 'Trace evidence'), t('模型调用工具', 'Tool call')],
    ['sum', t('逐笔复算', 'Reconcile'), t('程序执行规则', 'Rule engine')],
    ['shield', t('控制提交', 'Review gate'), t('交给复核人', 'Human review')],
  ];
  // Match the button order. The last stage opens the demo instead of a single document.
  const contents = [
    [
      t('先看申报数来自哪里', 'Start with the source of the claim'),
      t(
        '送审稿和台账写着同一个数，但送审稿引用了台账。要验证这笔贷款，还需要查银行原件。',
        'The draft cites the ledger. A repeated number is still a single claim. The bank records provide independent evidence.',
      ),
      t('浏览 6 份初始材料', 'Browse the six initial files'),
      'M01',
      t('数据形式', 'Data format'),
      t(
        '虚构的中文摘录。点开材料查看原文和出处。',
        'Open a file to see the original Chinese excerpt and its page or cell reference. All records are synthetic.',
      ),
      null,
    ],
    [
      t('提款申请能证明钱到账了吗？', 'Did the requested funds arrive?'),
      t(
        '模型从材料里提取申请编号，选择查流水或读原件。Harness 检查工具名和参数，只在当前版本的材料中查找证据。',
        'The model can ask to trace a draw or read a source. The harness validates the request and limits each lookup to the current file set.',
      ),
      t('查看提款申请书', 'Read the draw request'),
      'M06',
      t('AI Harness · 只读工具', 'AI Harness · Read-only tools'),
      t(
        '按申请编号查放款，或按材料编号定位原文。每次调用都保留参数和返回内容。',
        'Look up settlements by request ID or open a document by file ID. Each call records its arguments and result.',
      ),
      ['trace_drawdown', 'read_loan_document'],
    ],
    [
      t('还款里的利息要扣掉吗？', 'How much of a payment reduces principal?'),
      t(
        '程序把金额统一换算成分，分开处理本金和利息。只按银行结算日计入当月流水，同一笔放款只算一次。',
        'The program calculates in integer fen. It separates interest from principal, checks settlement dates and counts each bank transaction once.',
      ),
      t('查看本息明细', 'See the payment split'),
      'M05',
      t('AI Harness · 强制复算', 'AI Harness · Required check'),
      t(
        '期初本金加当月实际放款，减当月归还本金。再与送审稿和银行期末余额核对。',
        'Opening principal plus settled draws less principal repaid. The result is compared with the draft and bank statement.',
      ),
      ['reconcile_principal'],
    ],
    [
      t('金额对上就可以提交吗？', 'Is a matching balance enough?'),
      t(
        '只有整月明细齐全、余额一致且没有冲突，才允许提交人工复核。撤下关键凭证后，旧签认只保留在历史记录里。',
        'Submission requires a complete monthly statement, matching balances and no conflicts. Remove evidence and the prior sign-off stays with its original version.',
      ),
      null,
      null,
      t('AI Harness · 操作权限', 'AI Harness · Permissions'),
      t(
        '模型没有提交或签认权限。经办人可尝试提交，复核人只签认当前这一版材料。',
        'The model cannot submit or sign. The operator requests review. Only the reviewer can sign the current version.',
      ),
      ['canSubmit', 'approvalValid'],
    ],
  ];
  // The selected entry supplies a question, a source link and either term keys or file shortcuts.
  const [title, body, link, id, label, explanation, keys] = contents[stage];
  // Each row of the technology list pairs a layer with its responsibility and a concrete example.
  const capabilities = [
    [
      t('交互前端', 'Interface'),
      t('同屏比较两种核验方式', 'Compare both reviews side by side'),
      t(
        '保留模型原答，同时展示查证和复算过程，说明为何允许或拦截提交。可随时切换中英文，点开凭证核对原文。',
        'Read the original answer alongside the evidence checks, calculations and reasons for a block. Switch languages or open the source records without restarting.',
      ),
    ],
    [
      t('模型推理', 'AI review'),
      t('同一个模型，两种查证方式', 'Give both paths the same evidence'),
      t(
        '每轮让同一个模型读同一批材料。一边直接回答，另一边先查凭证再解释。即使两边金额相同，也能比较两份答复给出的依据。',
        'The same model reads the same records twice. One answer is direct. The other follows a lookup and a balance check. Compare the evidence cited even when the amounts match.',
      ),
    ],
    [
      'AI Harness',
      t('让每次查证都有记录', 'Trace each evidence check'),
      t(
        '模型只能查当前材料和关联流水，不能提交或签认。打开调用日志，可以看到查了什么、找到了哪些凭证，以及程序何时作出判断。',
        'The model can look up current files and related transactions. Only people can submit or sign. The log shows each request, the evidence returned and when the system reached its decision.',
      ),
    ],
    [
      t('业务规则', 'Review rules'),
      t('金额对上了，还要核对材料', 'Check completeness as well as the balance'),
      t(
        '缺少整月明细，即使差额为零也会拦截。补齐并核对一致后可提交复核。签认后若撤下关键明细，原签认随即失效，历史记录仍可查阅。',
        'A zero gap still leaves submission blocked if the monthly statement is missing. Review can proceed once the records reconcile. Removing that statement invalidates the sign-off but preserves its history.',
      ),
    ],
  ];
  // Convert the declared amount from fen to yuan for the cover. Map each stage to a button
  // with its index and pressed state, then render each technology layer as a definition.
  return `<section class="hero" aria-labelledby="title">
    <div class="pitch">
      <div class="eyebrow"><i></i>${t('融资材料智能核验', 'Loan verification')} <span>/</span> AI Harness</div>
      <h1 id="title">${t('这笔贷款，<br>凭证<span>对得上</span>吗？', 'Does the evidence<br><span>add up?</span>')}</h1>
      <p>${t('Loan Proof 帮你核对送审稿与银行凭证。AI 追查放款，程序逐笔复算本金。缺少关键材料时，系统会拦住提交。', 'Loan Proof checks a loan submission against bank records. AI traces the evidence, code recalculates principal, and missing records block submission.')}</p>
      <div class="cta"><a class="primary" href="#demo">${t('进入实时演示', 'Open live demo')}${icon('arrow')}</a>
        <a href="#workflow">${t('了解核验流程', 'Explore the workflow')}${icon('down')}</a></div>
    </div>
    ${cover(t, (initialCase.result.declared / 100).toLocaleString('en-US'))}
  </section>
  <section id="workflow" class="workbench">
    <div class="between"><h2>${t('AI Harness 如何核验一笔贷款？', 'How does the harness verify a loan?')}</h2>
    <span class="hint">${t('选择核验环节，点开材料或术语查看详情', 'Choose a stage, then select a file or term')}</span></div>
    <div class="stations">${steps
      // Pair each stage button's index with its matching explanation and pressed state.
      .map(([p, s, n], i) =>
        btn(
          'stage',
          '<span class="station-icon">' +
            icon(p) +
            '</span><span><small>0' +
            (i + 1) +
            '　' +
            n +
            '</small><strong>' +
            s +
            '</strong></span>',
          'station',
          'aria-pressed="' + (stage === i) + '" data-index="' + i + '"',
        ),
      )
      .join('')}</div>
    <div class="topic" aria-live="polite">
      <div><h3>${title}</h3><p>${body}</p>
        ${link ? btn('sample', link + icon('upRight'), 'text-action', 'id="browse-files" aria-haspopup="dialog" data-id="' + id + '"') : '<a class="text-action" href="#demo">' + t('试试提交复核', 'Try submitting for review') + icon('arrow') + '</a>'}</div>
      <div><h4>${label}</h4><p>${explanation}</p>${keys ? termButtons(keys, en) : fileButtons(en)}</div>
    </div>
  </section>
  <section id="stack">
    <div><div class="eyebrow"><i></i> ${t('技术栈', 'Tech stack')}</div>
      <h2>${t('从原始材料<br>到复核记录', 'From source files <br>to a review trail')}</h2>
      <p>${t('演示使用固定格式的虚构材料，模拟内部复核。无需上传文件，也不会向外发送任务。', 'A simulated internal review using synthetic, fixed-format records. No uploads or external submissions.')}</p>
    </div>
    <dl class="capabilities">${capabilities
      .map(
        // Render the layer, purpose and description as a definition list without navigation links.
        ([layer, title, description]) =>
          `<div><dt>${layer}</dt><dd><strong>${title}</strong><p>${description}</p></dd></div>`,
      )
      .join('')}</dl>
  </section>
  <div class="endcap"><h2>${t('同一模型，同一批材料。亲自对比两种结果。', 'One model, one set of records. Compare both paths.')}</h2><a class="primary" href="#demo">${t('进入实时演示', 'Open live demo')}${icon('arrow')}</a></div>`;
}
