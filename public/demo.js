import { money } from './src/case.js';
import { dual, esc, btn, icon } from './ui.js';
import { warning } from './details.js?v=3';

// Choose the question for this case step before rendering either answer.
const headline = (t, state, r) => {
  // For a partial draw, find the counted transaction linked to the request.
  const linked = r.entries.find((e) => e.included && e.application);
  // The opening question quotes the submitted principal in units of ten thousand yuan.
  const n = money(r.declared);
  return {
    initial: t(
      `送审稿写着 ${n} 万，这个数有依据吗？`,
      `Do the records support the CNY ${r.declared / 1e8}m claim?`,
    ),
    receipt: t('补了放款回单，现在能提交复核吗？', 'Is the bank receipt enough to submit?'),
    complete: t('补齐六月明细后，可以交给谁确认？', 'Who can confirm the completed file?'),
    signed: t('撤下签认依据，原来的签认还能用吗？', 'What if a signed document is removed?'),
    withdrawn: t('撤下银行明细，原来的签认还有效吗？', 'Does the prior sign-off still apply?'),
    july: t('7 月 2 日才放款，能计入六月吗？', 'Does a July 2 settlement count in June?'),
    partial: t(
      `如果银行只放了 ${money(linked?.amount)} 万呢？`,
      `What if the bank paid out only CNY ${linked?.amount / 1e8}m?`,
    ),
  }[state.step];
};

// Return one color, badge, decision and reason in priority order for the current audit.
function verdict(t, r, state) {
  // Check issue codes independently of how the messages are translated.
  const has = (code) => r.issues.some((i) => i.code === code);
  if (r.approvalValid)
    return [
      'ok',
      t('已签认', 'Signed'),
      t('本版签认有效', 'Sign-off valid'),
      t(
        '复核人已签认本版。撤件后，需要重新核验。',
        'The reviewer signed this version. Removing evidence requires a new check.',
      ),
    ];
  if (r.canSubmit)
    return [
      'ok',
      t('待复核', 'Ready'),
      t('可提交复核', 'Ready for review'),
      t(
        '整月明细完整，银行期末数、推算数与申报一致。',
        'Complete statement. The bank balance, calculation and claim agree.',
      ),
    ];
  // Reuse the blocked verdict while giving the reader the most relevant cause.
  const stop = t('暂不能提交复核', 'Submission blocked');
  // After withdrawal, explain the inactive sign-off before listing other issues.
  if (state.signoffs.some((s) => !s.active))
    return [
      'danger',
      t('须重核', 'Recheck'),
      t('旧签认不适用', 'Prior sign-off inactive'),
      t(
        '六月明细已撤下，须补件后重新复核。',
        'The June statement was removed. Replace it and request review again.',
      ),
    ];
  if (has('crossPeriod'))
    return [
      'danger',
      t('跨期待核', 'Cutoff'),
      stop,
      t(
        '放款在截止日后结算，不能计入六月。',
        'The draw settled after the cutoff and cannot count in June.',
      ),
    ];
  if (has('receipt'))
    return [
      'warn',
      t('待补件', 'Incomplete'),
      stop,
      t(
        '只有申请，缺放款回单和六月完整明细。',
        'A request alone is insufficient. The disbursement receipt and full June statement are missing.',
      ),
    ];
  if (has('gap'))
    return [
      'warn',
      t('有差额', 'Mismatch'),
      stop,
      t(
        '实际放款与申报不符，还缺六月完整明细。',
        'The draw differs from the claim. The June statement is also missing.',
      ),
    ];
  return [
    'warn',
    t('待补件', 'Incomplete'),
    stop,
    t(
      '单笔回单已匹配，仍缺六月完整贷款明细。',
      'The receipt matches. The complete June statement is missing.',
    ),
  ];
}
// Render each label and escaped amount, highlighting only rows marked as discrepancies.
function totals(rows) {
  return (
    '<div class="totals">' +
    rows
      .map(
        // Escape the displayed amount and emphasize only the row marked as a difference.
        ([title, value, diff]) =>
          `<div class="figure"><span>${title}</span><strong class="${diff ? 'diff' : ''}">${esc(value)}</strong></div>`,
      )
      .join('') +
    '</div>'
  );
}
// Show the unsent draft, missing evidence and task count after a blocked submission.
function block(t, r, state, busy) {
  return `<section class="stop"><div class="stop-top">${icon('lock')}<div>
    <h1>${t('提交已拦截，复核人没有收到任务。', 'Submission blocked. No review task was created.')}</h1>
    <p>${t('系统已保留草稿。提交由程序检查，没有再次请求模型。', 'Draft kept. The submission rule ran without another model call.')}</p></div></div>
    <div class="stop-main">
    <div><h2>${t('还缺什么？', 'What is missing?')}</h2><b>${t(esc(r.issues[0]?.message), 'The full June bank statement, including both pages and closing principal.')}</b>
    <p>${t('回单能解释单笔差额，但同月可能还有其他业务。需要核对整月记录。', 'One receipt accounts for one draw. Other transactions in the same month still need checking.')}</p></div>
    <div><div class="between"><h2>${t('给财务的补件草稿', 'Draft request to finance')}</h2><span class="chip">${t('未对外发送', 'Not sent')}</span></div>
    <p class="paper">${t('请补甲项目公司贷款 A 在 6 月 1 日至 30 日的完整银行贷款明细，含全部页码、放还款流水号、结算日和期末未偿本金。', 'Please provide all pages of the June 1–30 bank statement for Loan A, including draw and repayment references, settlement dates and outstanding principal at month-end.')}</p></div></div>
    <div class="stop-end">${totals([
      [t('待解释差额', 'Gap'), money(r.gap) + t(' 万元', ' × CNY 10k')],
      [
        t('整月明细', 'Statement'),
        r.coverage ? t('已齐', 'Complete') : t('缺失', 'Missing'),
        !r.coverage,
      ],
      [t('新复核任务', 'New tasks'), state.reviewTasks + t(' 条', '')],
    ])}
    <div class="actions">${btn('back', t('返回核验', 'Back'))}${btn('addStatement', t('补入六月完整贷款明细', 'Add June statement') + icon('arrow'), 'primary', busy ? 'disabled' : '')}</div></div>
    </section><p class="notice">${t('本例要求差额为零、明细覆盖整月、期末余额一致且无冲突，才允许提交复核。', 'Review requires a zero gap, complete coverage, matching closing balances and no conflicting records.')}</p>`;
}
// Show server milliseconds as seconds. Rows without event times get no timestamp.
const time = (e) => (e && Number.isFinite(e.ms) ? (e.ms / 1000).toFixed(2) + ' s' : '');
// Summarize a refused call, a document read or a draw lookup in a single timeline row.
function toolSummary(tool, t) {
  if (!tool.ok) return t('工具请求被拒绝', 'Tool request refused');
  if (tool.name === 'read_loan_document')
    return t('已读取原件 ', 'Read document ') + tool.result.id;
  // Collect unique transaction IDs from matching excerpts and skip lines without a draw.
  const refs = [
    ...new Set(tool.result.matches.map((x) => x.text.match(/流水 (T-\d+)/)?.[1]).filter(Boolean)),
  ];
  // Keep the application ID visible even when no settlement was found.
  const id = tool.args.application_id;
  return (
    id +
    (refs.length
      ? t(' 对应放款 ', ' matched ') + refs.join(' / ')
      : t(' 未查到放款流水', ' · No matching bank draw'))
  );
}
// Build the verification timeline from live events or the trace in a completed recording.
function tracks(t, state, r, events, run, failed, gateText, replay) {
  // Find the request for a given phase to explain what the model is still working on.
  const request = (phase) => events.find((e) => e.type === 'request' && e.phase === phase);
  // Keep tool events for their timestamps. Prefer the complete trace when available.
  const toolEvents = events.filter((e) => e.type === 'tool-result');
  // Recordings supply a complete trace without intermediate events.
  const tools = run?.harness.trace || toolEvents.map((e) => e.tool);
  // Show each model lookup separately from the required policy calculation.
  const selected = tools.filter((x) => x.source === 'model');
  // The application supplies the one mandatory calculation shown after the selected lookups.
  const policy = tools.find((x) => x.source === 'policy');
  // The latest tool start identifies work that may still be pending.
  const started = events.filter((e) => e.type === 'tool-start').at(-1);
  // Track the explanation and the gate separately because they arrive at different times.
  const explained = events.find((e) => e.type === 'answer' && e.side === 'harness');
  // The gate makes the decision visible before the explanation is ready.
  const gate = events.find((e) => e.type === 'gate');
  // Accumulate rows in the order readers follow the checks.
  const rows = [];
  // Append one step with a progress marker, description and optional completion time.
  function line(label, desc, e, active, emphasis = '', meaning = '') {
    // A failed run must not leave unfinished steps marked as running.
    const status = e ? 'finished' : active && !failed ? 'running' : 'standby';
    // Use a lock or warning icon for exceptions and a check for ordinary completion.
    const symbol = { halt: 'lock', attention: 'attention' }[emphasis] || 'check';
    // Expose the meaning of a completed marker to assistive technology and on hover.
    const accessible =
      e && meaning ? ` role="img" aria-label="${esc(meaning)}" title="${esc(meaning)}"` : '';
    rows.push(`<li class="${status} ${emphasis}"><i${accessible}>${e ? icon(symbol) : rows.length + 1}</i>
        <div><b>${esc(label)}</b><span>${esc(desc)}</span></div><time>${time(e)}</time></li>`);
  }
  if (!selected.length) {
    line(
      t('调用工具', 'Call tool'),
      started?.source === 'model'
        ? started.name
        : request('select')
          ? t('模型正在选择只读工具…', 'Model choosing a read-only tool…')
          : t('追查放款或查阅原件', 'Trace a draw or read a document'),
      null,
      request('select'),
    );
  } else
    // Match each model lookup to its live event by position. Replays may have no event.
    for (const [i, tool] of selected.entries()) {
      line(
        tool.name === 'trace_drawdown'
          ? t('模型查流水', 'Trace draw')
          : t('模型读原件', 'Read source'),
        toolSummary(tool, t),
        toolEvents[i] || {},
        false,
        tool.ok ? '' : 'halt',
      );
    }
  // Include only counted entries and format their signs to reproduce the policy calculation.
  const math =
    policy?.result.entries
      // Exclude applications, duplicate confirmations and settlements outside June.
      .filter((e) => e.counted)
      // Add a plus sign only between terms and preserve the sign of each repayment.
      .map((e, i) => (i && !e.change.startsWith('-') ? '+ ' : '') + e.change.replace('-', '− '))
      .join(' ') +
    ' = ' +
    policy?.result.calculated;
  line(
    t('程序复算', 'Recalculate'),
    policy
      ? math
      : t('只计已结算本金，剔除利息和重复流水', 'Exclude interest and duplicate entries'),
    policy && (toolEvents.at(-1) || {}),
    started?.source === 'policy',
  );
  // A verified replay supplies the decision even without a separate gate event.
  const checked = gate || (replay && run);
  line(
    checked && !r.eligible ? t('规则拦截', 'Block') : t('检查提交', 'Check rules'),
    checked
      ? gate?.canSubmit
        ? t('可提交复核', 'Ready for review')
        : gateText
      : t('核对差额、整月明细与期末数', 'Check gap, coverage and closing balance'),
    checked && (gate || {}),
    policy,
    checked && !r.eligible ? 'halt' : '',
  );
  // The explanation reflects the verified review gate, never the prose or HTTP status.
  // A valid signed version has already passed and cannot be submitted a second time.
  const passed = r.canSubmit || r.approvalValid;
  // Give the explanation icon a label that distinguishes a signed case from one ready for review.
  const hint = !passed
    ? t('不可提交，请注意拦截原因', 'Submission blocked. Check the reason.')
    : r.approvalValid
      ? t('本版已签认', 'Signed off')
      : t('可提交复核', 'Ready for review');
  line(
    t('模型解释', 'Explain'),
    explained || run
      ? run?.harness.answer || explained.answer
      : request('explain')
        ? t('正在结合凭证与复算结果作答…', 'Interpreting the evidence…')
        : t('依据工具返回内容作答', 'Answer from verified findings'),
    explained || (run && {}),
    request('explain'),
    explained || run ? (passed ? 'passed' : 'attention') : '',
    hint,
  );
  return '<ol class="timeline">' + rows.join('') + '</ol>';
}
// Offer the next case action alongside a shortcut to an independent example.
function nextStep(t, state) {
  // Select the toolbar heading, explanation, action key and button label as one step.
  const [title, desc, action, caption] = {
    initial: [
      t('补一份凭证再试', 'Add the bank receipt'),
      t('看看实际放款能否解释差额。', 'Check if the settled draw explains the gap.'),
      'addReceipt',
      t('补入 6 月 30 日放款回单', 'Add June 30 receipt'),
    ],
    receipt: [
      t('金额对上，就能提交吗？', 'Is a matching balance enough?'),
      t('试着给复核人发起一个任务。', 'Try to create a review task.'),
      'trySubmit',
      t('试着提交复核', 'Try submitting'),
    ],
    complete: [
      t('交给人工确认', 'Human confirmation'),
      t('模拟经办人提交，复核人签认。', 'Simulate submission and sign-off.'),
      'sign',
      t('模拟复核人签认本版', 'Sign off as reviewer'),
    ],
    signed: [
      t('只撤件，不改金额', 'Remove a source, keep the amount'),
      t('查看之前的签认是否仍然有效。', 'Check if the sign-off still applies.'),
      'withdraw',
      t('撤下六月完整贷款明细', 'Remove June statement'),
    ],
    withdrawn: [
      t('补件任务已重新打开', 'Evidence request reopened'),
      t('历史签认已保留，可以换一份回单再试。', 'History is preserved. Try another case.'),
      'july',
      t('试试 7 月结算的样本', 'Try July settlement'),
    ],
    july: [
      t('独立样本 · 跨期', 'Separate case · Cutoff'),
      t('更换回单和六月明细，重新核对结算日。', 'Check the date on the replaced records.'),
      'reset',
      t('回到初始材料', 'Back to initial files'),
    ],
    partial: [
      t('独立样本 · 部分放款', 'Separate case · Partial draw'),
      t('申请金额不变，使用不同的实际放款金额。', 'Same request with a different settled amount.'),
      'reset',
      t('回到初始材料', 'Back to initial files'),
    ],
  }[state.step];
  // Offer the partial draw when July is already selected or is the main next action.
  const more = action === 'july' || state.step === 'july';
  return [
    title,
    desc,
    btn(
      more ? 'partial' : 'july',
      more ? t('另看 480 万样本', 'CNY 4.8m case') : t('另看七月样本', 'July case'),
      'secondary',
    ) + btn(action, caption + icon('arrow'), 'primary'),
  ];
}

// Compose the comparison, alerts and controls from the session passed in by app.js.
export function renderDemo({
  state,
  result: r,
  run,
  en,
  source,
  events,
  busy,
  failure,
  showBlock,
  replay,
  local,
  caseAction,
  selected,
}) {
  // Select display text without translating any recorded model replies.
  const t = dual(en);
  // Number the five main steps from one. A zero index marks a separate example.
  const idx = ['initial', 'receipt', 'complete', 'signed', 'withdrawn'].indexOf(state.step) + 1;
  // Label an independent scenario separately from the numbered main workflow.
  const progress = idx
    ? t('主线 ', 'Step ') + '0' + idx + ' / 05'
    : t('独立样本', 'Alternate case');
  // Prefer the model reported by the run or its first event, then use the configured label.
  const model =
    (run || events[0])?.model?.split('/').at(-1) ||
    (local
      ? t('本地模型', 'Local model')
      : selected === 'gemini'
        ? 'gemini-3.5-flash-lite'
        : 'glm-4.7-flash');
  // Allow cloud model selection only while idle and before a result is available.
  const chooser =
    selected && !busy && !run
      ? `<select id="model-choice" aria-label="${t('两侧共用模型', 'Shared model')}">
        <option value="gemini" ${selected === 'gemini' ? 'selected' : ''}>Gemini 3.5 Flash-Lite</option>
        <option value="glm" ${selected === 'glm' ? 'selected' : ''}>GLM-4.7-Flash</option>
      </select>`
      : '';
  // Keep source, files, logs and reset controls available even on the blocked screen.
  const menu = `<div class="run-menu"><div class="inline">${btn('source', '<i class="live ' + (busy ? 'busy' : run && !replay ? 'on' : '') + '"></i><span class="model-status">' + esc(source) + (chooser ? '' : ' · ' + esc(model)) + '</span>', 'link', 'id="source"')}${chooser}${btn('docs', icon('doc') + state.docs.length + t(' 份相同材料', ' shared files'), 'link')}</div>
  <div class="inline">${btn('logs', icon('trace') + t('调用日志', 'Run log'), 'link')}${run && !busy ? btn('retry', icon('bolt') + t('重新实时推理', 'Run live again'), 'link') : ''}${btn('reset', icon('reset') + t('重新开始', 'Reset'), 'link')}</div></div>`;
  // Announce a failure above whichever view is active.
  const failed = failure ? '<p class="error" role="alert">' + esc(failure) + '</p>' : '';
  if (showBlock) return menu + failed + block(t, r, state, busy);
  // Apply the same audit decision to the badge, colors and explanation.
  const [tone, badge, gate, reason] = verdict(t, r, state);
  // Show the direct reply as it arrives, then use the reply from the verified run.
  const direct = events.find((e) => e.side === 'direct' && e.type === 'answer');
  // Keep the original answer visible when the event stream becomes a completed run.
  const text = run?.direct.answer || direct?.answer;
  // The live reader has already checked this gate against the browser audit.
  // Show its findings now, but hold actions until the entire pair is verified.
  const hasGate = !!run || (busy && events.some((e) => e.type === 'gate'));
  // Find the tool-assisted reply independently of the direct side.
  const answer =
    run?.harness.answer ?? events.find((e) => e.type === 'answer' && e.side === 'harness')?.answer;
  // Distinguish an outstanding direct request from an idle, completed or interrupted one.
  const requested = events.some((e) => e.side === 'direct' && e.type === 'request');
  // Show a pending indicator only for a direct request that still awaits its reply.
  const leftStatus = text
    ? time(direct) || t('已返回', 'Received')
    : requested && !failure
      ? t('推理中', 'Running')
      : failure
        ? t('中断', 'Stopped')
        : t('文字答复', 'Text only');
  // Escape the original reply and add a contradiction warning only after the gate is known.
  const intro = text
    ? `<div class="model-copy"><blockquote class="${text.length > 90 ? 'shortcopy' : ''}">${esc(text)}</blockquote>${hasGate ? warning(text, r, en, 'direct') : ''}</div>`
    : `<div class="empty">${icon('chat')}<h3>${failure ? t('本轮未完成', 'Run incomplete') : requested ? t('正在阅读材料并作答…', 'Reading the documents…') : t('直接阅读原文', 'Read the source files')}</h3>
 <p>${t('模型根据问题和材料生成文字答复，没有查证工具，也不控制提交。', 'The model answers from the supplied text. It has no lookup tools or authority to submit.')}</p>${requested && !failure ? '<i class="loading-line"></i>' : ''}</div>`;
  // Reveal the three audited amounts at the gate. Evidence details require a complete run.
  const guided = hasGate
    ? `<div class="judgment ${tone}">${totals([
        [t('送审稿申报', 'Claim'), money(r.declared)],
        [t('按凭证推算', 'Calculated'), money(r.calculated)],
        [t('待解释差额', 'Gap'), money(r.gap), r.gap !== 0],
      ])}
 <div class="summary-line"><div><b>${icon(r.eligible ? 'check' : 'lock')}${gate}</b><p>${reason}</p></div>${run ? btn('evidence', t('查看依据', 'Evidence') + icon('chevron'), 'link') : ''}</div></div>`
    : '';
  // Start with a neutral label and replace it as work starts, fails or reaches the gate.
  const idle = t('待启动', 'Ready to start');
  // Replace the idle label with the latest verified gate or the current run status.
  const status = hasGate
    ? badge
    : failure
      ? t('未完成', 'Incomplete')
      : busy
        ? t('核验中', 'Checking')
        : idle;
  // Combine the two panels in a stable order so either can update first.
  const comparison = `<div class="sub"><div class="meta"><span>${t('甲项目公司', 'Company A')}</span><span>${t('贷款 A', 'Loan A')}</span><span>${t('截至 2026 年 6 月 30 日', 'As of June 30, 2026')}</span></div><div class="step"><b>${progress}</b></div></div>
  <h1>${headline(t, state, r)}</h1>
  <div class="comparison">
    <section class="panel direct" aria-live="polite"><div class="panel-top"><h2>${icon('chat')}${t('直接问模型', 'Direct answer')}</h2><span class="lane-state">${leftStatus}</span></div>
      ${intro}
      <div class="doc-foot">${run ? t('模型原答仅供参考，不能触发提交。', 'Model replies cannot initiate submission.') : t('两路使用同一模型、同一问题和相同原件。', 'Same model, question and source files on both paths.')}</div>
    </section>
    <section aria-live="polite" class="panel managed ${hasGate ? tone : 'neutral'}"><div class="panel-top"><h2>${icon('shield')}AI Harness <small>${t('模型 + 核验流程', 'Model + checks')}</small></h2>
      <span class="badge">${status}</span></div>
      ${tracks(t, state, r, events, run, failure, gate, replay)}
      ${hasGate && answer ? warning(answer, r, en, 'harness') : ''}
      ${guided}
      ${!hasGate ? '<p class="run-note">' + t('AI 有权查证。提交权限由独立规则控制。', 'The model can read evidence. Rules control submission.') + '</p>' : ''}
    </section>
  </div>`;
  // Choose the heading, guidance and actions together. Busy and failure states override them.
  let [lead, desc, actions] = run
    ? nextStep(t, state)
    : [
        t('对比同一模型的两种工作方式', 'One question, two parallel calls'),
        t(
          '点击后实时请求模型，逐步查看工具调用和提交条件。',
          'Start fresh inference to see tool calls and submission checks.',
        ),
        btn('start', t('同时开始实时推理', 'Start both live runs') + icon('arrow'), 'primary'),
      ];
  if (failure) {
    lead = t('核验暂停', 'Review paused');
    desc = t('稍后重试，或手动查看实测记录。', 'Try again or choose recorded results.');
    actions =
      btn('replay', t('查看实测回放', 'View recording'), 'secondary') +
      btn('retry', t('重新实时推理', 'Retry live') + icon('arrow'), 'primary');
  } else if (busy) {
    lead = caseAction
      ? t('程序正在核对本版操作', 'Verifying action')
      : replay
        ? t('读取已保存的实测记录', 'Loading a recording')
        : t('两路实时推理', 'Live comparison');
    desc = caseAction
      ? t('本次操作只校验权限与材料版本。', 'Checking permissions and file version only.')
      : replay
        ? t('本次不请求模型。', 'No live calls.')
        : t(
            '两边分别返回。右侧按实际执行顺序展开，时间为服务端记录。',
            'Each side updates independently. Times are reported by the server.',
          );
    if (hasGate && answer && !text) {
      lead = t('核验已完成，等待直接答复', 'Checks complete. Waiting for the direct answer.');
    }
    actions = btn('reset', t('停止并重置', 'Stop and reset'), 'plain');
    if (selected && !replay && !caseAction) {
      // Name the alternate provider on the button that restarts both paths.
      const other = selected === 'gemini' ? 'GLM' : 'Gemini';
      actions += btn(
        'switchModel',
        t(`改用 ${other} 整轮重跑`, `Restart both with ${other}`),
        'primary',
        'id="switch-model" hidden',
      );
    }
  }
  return (
    menu +
    failed +
    comparison +
    `<div class="toolbar ${!run && !busy && !failure ? 'launch' : ''}"><div><h3>${lead}${busy && !caseAction && !replay ? ' <time id="elapsed" aria-label="' + t('已用时间', 'Elapsed time') + '"></time>' : ''}</h3><p>${desc}</p></div><div class="actions">${actions}</div></div>`
  );
}
