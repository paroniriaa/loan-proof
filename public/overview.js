import { btn, dual, github, icon } from './ui.js';
import { cover } from './cover.js';
import { resolveCase } from './src/case.js';

const sample = resolveCase([]);
export function header(en, demo) {
  const selected = demo
    ? 'demo'
    : ['workflow', 'stack'].includes(location.hash.slice(1))
      ? location.hash.slice(1)
      : 'home';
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
export function overview(en, stage) {
  const t = dual(en);
  const steps = [
    ['stack', t('整理材料', 'Source files'), t('输入', 'Input')],
    ['search', t('追查凭证', 'Trace evidence'), t('模型调用工具', 'Tool call')],
    ['sum', t('逐笔复算', 'Reconcile'), t('程序执行规则', 'Rule engine')],
    ['shield', t('控制提交', 'Review gate'), t('交给复核人', 'Human review')],
  ];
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
        '虚构的中文文本摘录，保留材料编号、页码与表格位置。',
        'Synthetic Chinese text extracts with file IDs, page references and cell addresses.',
      ),
      'M01　M02　M03　M04　M05　M06',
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
      'trace_drawdown　 read_loan_document',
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
      'reconcile_principal',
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
      'canSubmit　 approvalValid',
    ],
  ];
  const [title, body, link, id, label, explanation, code] = contents[stage];
  const technologies = [
    [
      t('交互前端', 'Interface'),
      'JavaScript · GitHub Pages',
      t(
        '中英文原地切换，两侧按事件流更新。',
        'Switch languages in place and watch both paths update as events arrive.',
      ),
      'public/app.js',
    ],
    [
      t('模型推理', 'Inference'),
      'Gemini 3.5 Flash-Lite · GLM-4.7-Flash',
      t(
        '可切换云端模型。每轮两侧共用同一模型，本机可用 Qwen3。',
        'Choose one cloud model for both paths. Qwen3 runs locally.',
      ),
      'worker.js',
    ],
    [
      'AI Harness',
      'Cloudflare Workers · NDJSON',
      t(
        '校验调用权限，将工具结果和复核状态逐步发送给浏览器。',
        'Validate tool permissions and stream results and review decisions to the browser.',
      ),
      'src/agent.js',
    ],
    [
      t('业务规则', 'Business rules'),
      'JavaScript · Node.js',
      t(
        '前后端独立重算，检查金额、证据完整性与签认版本。',
        'Browser and server cross-check balances, document coverage and signed versions.',
      ),
      'src/ledger.js',
    ],
  ];
  return `<section class="hero" aria-labelledby="title">
    <div class="pitch">
      <div class="eyebrow"><i></i>${t('融资材料智能核验', 'Loan verification')} <span>/</span> AI Harness</div>
      <h1 id="title">${t('这笔贷款，<br>凭证<span>对得上</span>吗？', 'Does the evidence<br><span>add up?</span>')}</h1>
      <p>${t('Loan Proof 帮你核对送审稿与银行凭证。AI 追查放款，程序逐笔复算本金。缺少关键材料时，系统会拦住提交。', 'Loan Proof checks a loan submission against bank records. AI traces the evidence, code recalculates principal, and missing records block submission.')}</p>
      <div class="cta"><a class="primary" href="#demo">${t('进入实时演示', 'Open live demo')}${icon('arrow')}</a>
        <a href="#workflow">${t('了解核验流程', 'Explore the workflow')}${icon('down')}</a></div>
    </div>
    ${cover(t, (sample.result.declared / 100).toLocaleString('en-US'))}
  </section>
  <section id="workflow" class="workbench">
    <div class="between"><h2>${t('AI Harness 如何核验一笔贷款？', 'How does the harness verify a loan?')}</h2>
    <span class="hint">${t('选择环节，查看工作原理', 'Select a stage to explore')}</span></div>
    <div class="stations">${steps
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
        ${link ? btn('sample', link + icon('upRight'), 'text-action', 'data-id="' + id + '"') : '<a class="text-action" href="#demo">' + t('试试提交复核', 'Try submitting for review') + icon('arrow') + '</a>'}</div>
      <div><h4>${label}</h4><p>${explanation}</p><code>${code}</code></div>
    </div>
  </section>
  <section id="stack">
    <div><div class="eyebrow"><i></i> ${t('技术栈', 'Tech stack')}</div>
      <h2>${t('从原始材料<br>到复核记录', 'From source files <br>to a review trail')}</h2>
      <p>${t('演示使用固定格式的虚构材料，模拟内部复核。无需上传文件，也不会向外发送任务。', 'A simulated internal review using synthetic, fixed-format records. No uploads or external submissions.')}</p>
    </div>
    <div class="technologies">${technologies
      .map(
        ([
          layer,
          tech,
          desc,
          path,
        ]) => `<a href="${github}/blob/main/${path}" target="_blank" rel="noreferrer">
       <b>${layer}</b><div><strong>${tech}</strong><p>${desc}</p></div>${icon('upRight')}</a>`,
      )
      .join('')}</div>
  </section>
  <div class="endcap"><h2>${t('同一模型，同一批材料。亲自对比两种结果。', 'One model, one set of records. Compare both paths.')}</h2><a class="primary" href="#demo">${t('进入实时演示', 'Open live demo')}${icon('arrow')}</a></div>`;
}
