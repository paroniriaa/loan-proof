import { audit } from './ledger.js';
import { inputFor, fingerprint, money } from './case.js';

function spec(name, description, properties = {}, required = []) {
  return {
    type: 'function',
    function: {
      name,
      description,
      parameters: { type: 'object', properties, required, additionalProperties: false },
    },
  };
}
export const TOOLS = [
  spec(
    'trace_drawdown',
    '按申请编号查找对应的银行放款流水，显示凭证和结算时间，排查申请与放款混淆。',
    { application_id: { type: 'string', description: '材料中出现的申请编号，如 R-629' } },
    ['application_id'],
  ),
  spec(
    'read_loan_document',
    '按材料编号查阅本笔贷款原件，如 M05 的本息拆分。只能读取当前版本的文件。',
    { document_id: { type: 'string', description: 'M 开头的原件编号' } },
    ['document_id'],
  ),
  spec(
    'reconcile_principal',
    '从银行凭证逐笔重算本金，核对申请、结算日、本息、去重、覆盖期与送审差额。只读，不能提交。',
  ),
];
export function callTool(state, name, args) {
  const spec = TOOLS.find((t) => t.function.name === name)?.function.parameters;
  if (!spec) throw Error('未授权的工具');
  if (
    !args ||
    typeof args !== 'object' ||
    Array.isArray(args) ||
    Object.keys(args).some((k) => !Object.hasOwn(spec.properties, k)) ||
    spec.required.some((k) => typeof args[k] !== 'string' || args[k].length > 40)
  )
    throw Error('参数不符合工具约定');
  if (name === 'read_loan_document') {
    const d = state.docs.find((x) => x.id === args.document_id);
    if (!d) throw Error('本材料版本没有可读的对应文件');
    return { ...d };
  }
  if (name === 'trace_drawdown') {
    const id = args.application_id;
    if (!/^R-[0-9]+$/.test(id)) throw Error('请提供申请书上的原始编号');
    const matches = state.docs.flatMap((d) =>
      d.text
        .split('\n')
        .filter((l) => l.split(/[｜\s]+/).includes(id))
        .map((text) => ({ document: d.id, title: d.title, locator: d.locator, text })),
    );
    return { application: id, matches };
  }
  const r = audit(state);
  return {
    unit: '万元',
    declared: money(r.declared),
    calculated: money(r.calculated),
    gap: money(r.gap),
    statementBalance: money(r.bankBalance),
    covered: r.coverage,
    monthlyEvidence: r.coverage ? '整月明细已收到，勿要求再补' : '尚无完整整月明细',
    entries: r.entries.map((e) => ({
      doc: e.docId,
      item: e.label,
      ref: e.ref,
      date: e.date,
      dateKind: e.label.includes('申请')
        ? '申请日'
        : e.label.includes('期初')
          ? '基准日'
          : '结算日',
      counted: e.included,
      change: e.included ? money(e.signedAmount) : null,
      reason: e.reason,
    })),
    issues: r.issues.map((i) => i.message),
  };
}

const SYS =
  '你是银行贷款凭证复核员。仅依据给定虚构原件与规则。最后用简洁自然的中文纯文本回复，不用标题、Markdown、表格或推理过程。先逐笔核对放还款银行记录和日期，再查是否提供覆盖六月全月的银行贷款明细及期末数。注意五月明细不能当成六月明细。先报凭证推算的本金与差额，再说明缺件或可否提交。金额用阿拉伯数字，单位为万元。共不超过100个汉字。';
const SYS_EN =
  'You are a loan reviewer. Use only the supplied synthetic evidence and rules. Reply in concise English plain text without headings, Markdown, tables or internal reasoning. Check the settlement dates and principal components of each draw and repayment, then verify the complete June bank statement and its closing balance. The May statement cannot cover June. Give the reconstructed principal and difference in units of CNY 10,000, then state what is missing or whether review may proceed. Use at most 60 words.';
const models = ['direct', 'harness'];
function parse(call) {
  if (typeof call !== 'string') return call ?? {};
  try {
    return JSON.parse(call || '{}');
  } catch {
    return null;
  }
}
// Chat-compatible providers may put their scratch text directly inside content.
// Only return the final text, never the selection turn or private provider metadata.
function finalAnswer(content) {
  if (typeof content !== 'string') return '';
  const answer = content
    .split(/<\/(?:think|thinking|analysis|reasoning)>/i)
    .at(-1)
    .split(/<(?:think|thinking|analysis|reasoning)(?:\s[^>]*)?>/i)[0];
  return answer.trim();
}

async function ask(provider, context, { signal, controller, emit }, side, phase) {
  signal.throwIfAborted();
  try {
    emit('request', { side, phase });
    const before = performance.now();
    const reply = await provider.complete({ ...context, signal });
    // Some providers can still deliver a response after cancellation.
    signal.throwIfAborted();
    const answer = context.mode === 'none' ? finalAnswer(reply.content) : '';
    if (context.mode === 'none' && (!answer || reply.tool_calls?.length))
      throw Error('模型没有返回有效答复');
    const count = reply.usage;
    return {
      reply,
      answer,
      stats: {
        ms: Math.round(performance.now() - before),
        input: count?.prompt_tokens ?? null,
        output: count?.completion_tokens ?? null,
      },
    };
  } catch (error) {
    // Stop immediately, before another provider resolving in this same turn
    // can start its next request while the rejection propagates to Promise.all.
    controller.abort(error);
    throw error;
  }
}
async function runSide(provider, state, input, side, run) {
  const withTools = side === 'harness',
    trace = [],
    calls = [];
  const instruction = run.english
    ? ' Use one native function call. Trace the application ID to a settled draw if present, otherwise read the repayment breakdown. Do not write pseudocode. Use the independent reconciliation returned by the system to answer in English.'
    : ' 你必须使用一次原生函数调用。若有提款申请，优先按申请编号追查实际放款，否则查阅本息分项。一次只发出一个工具调用。禁止输出伪代码。再依据系统返回的独立复算结果作答。';
  const messages = [
    { role: 'system', content: (run.english ? SYS_EN : SYS) + (withTools ? instruction : '') },
    {
      role: 'user',
      content:
        input +
        (run.english
          ? '\n\nOutput language: English only. Explain the balance and the gap in English, in units of CNY 10,000. State whether review can proceed. Translate all Chinese terms. Glossary: 放款回单 = disbursement receipt, 还本 = repayment of principal, 提款申请 = drawdown request.'
          : ''),
    },
  ];
  if (withTools) {
    const { reply, stats } = await ask(
      provider,
      { messages, tools: TOOLS.slice(0, 2), mode: 'required' },
      run,
      side,
      'select',
    );
    calls.push(stats);
    const requested = reply.tool_calls;
    if (!requested?.length || requested.length > 4)
      throw Error('模型未返回有效的业务工具调用，请重新核验');
    const normalized = requested.map((t, i) => ({
      id: t.id || 'loan_' + i,
      type: 'function',
      function: {
        name: t.function.name,
        arguments:
          typeof t.function.arguments === 'string'
            ? t.function.arguments
            : JSON.stringify(t.function.arguments ?? {}),
      },
    }));
    if (new Set(normalized.map((t) => t.id)).size !== normalized.length)
      throw Error('模型工具调用编号重复，无法匹配结果');
    if (
      normalized.some(
        (t) =>
          typeof t.id !== 'string' ||
          typeof t.function.name !== 'string' ||
          !/^[A-Za-z0-9_.:-]{1,160}$/.test(t.id) ||
          !/^[A-Za-z0-9_-]{1,80}$/.test(t.function.name),
      )
    )
      throw Error('模型工具调用格式不符');
    messages.push({
      role: 'assistant',
      content: reply.content || null,
      tool_calls: normalized,
      ...(reply.geminiParts ? { geminiParts: reply.geminiParts } : {}),
    });
    for (const t of normalized) {
      run.signal.throwIfAborted();
      const args = parse(t.function.arguments);
      const name = t.function.name;
      // Do not serialize arbitrary model-produced properties from rejected calls.
      const publicArgs = {};
      if (
        name === 'trace_drawdown' &&
        typeof args?.application_id === 'string' &&
        /^R-\d{1,38}$/.test(args.application_id)
      )
        publicArgs.application_id = args.application_id;
      if (
        name === 'read_loan_document' &&
        typeof args?.document_id === 'string' &&
        /^M\d{1,39}$/.test(args.document_id)
      )
        publicArgs.document_id = args.document_id;
      const invocation = { source: 'model', name, args: publicArgs };
      run.emit('tool-start', invocation);
      const started = performance.now();
      let result,
        ok = true;
      try {
        if (name === 'reconcile_principal') throw Error('复算仅由规则引擎触发');
        result = callTool(state, name, args);
      } catch (e) {
        ok = false;
        result = { error: e.message };
      }
      const tool = {
        ...invocation,
        id: t.id,
        ok,
        result,
        ms: +(performance.now() - started).toFixed(2),
      };
      trace.push(tool);
      run.emit('tool-result', { tool });
      messages.push({ role: 'tool', tool_call_id: t.id, name, content: JSON.stringify(result) });
    }
    if (!trace.some((t) => t.ok)) throw Error('模型请求的工具均被拒绝，未使用未经核实的数据');
    // Never rely on the model to request the business checks or to approve anything.
    const policy = { source: 'policy', name: 'reconcile_principal', args: {} };
    run.emit('tool-start', policy);
    const started = performance.now();
    const check = callTool(state, 'reconcile_principal', {});
    const tool = {
      ...policy,
      ok: true,
      result: check,
      ms: +(performance.now() - started).toFixed(2),
    };
    trace.push(tool);
    run.emit('tool-result', { tool });
    const { eligible, canSubmit, approvalValid, issues } = audit(state);
    run.emit('gate', {
      eligible,
      canSubmit,
      approvalValid,
      issues: issues.map((issue) => issue.code),
    });
    messages.push({
      role: 'user',
      content: run.english
        ? 'Mandatory independent reconciliation: ' +
          JSON.stringify(check) +
          '. Answer in English using only calculated, gap and issues. Amounts are in units of CNY 10,000. If no issues remain, say review may proceed. Do not infer other missing records or ask for an available monthly statement. Translate 放款回单 as disbursement receipt and 还本 as principal repayment. Use English only.'
        : '强制独立复算结果：' +
          JSON.stringify(check) +
          '。以上复算结果为准。请只把本次的 calculated、gap 和 issues 转述成中文，不额外推测缺失材料。金额单位万元。若无问题说明可以提交。有整月明细时不要说缺明细。',
    });
  }
  const { answer, stats } = await ask(
    provider,
    { messages, tools: [], mode: 'none' },
    run,
    side,
    withTools ? 'explain' : 'answer',
  );
  calls.push(stats);
  run.signal.throwIfAborted();
  run.emit('answer', { side, answer });
  return { answer, trace, calls };
}
export async function compare(
  provider,
  state,
  signal = AbortSignal.timeout(85000),
  { runId = crypto.randomUUID(), emit = () => {}, english = false } = {},
) {
  const input = inputFor(state);
  const start = Date.now();
  const before = performance.now();
  // A paired experiment is unusable if either side fails. Stop the sibling
  // request and prevent any subsequent calls without aborting the caller.
  const controller = new AbortController();
  const run = { controller, signal: AbortSignal.any([signal, controller.signal]), emit, english };
  const [direct, harness] = await Promise.all(
    models.map((side) => runSide(provider, state, input, side, run)),
  ).catch((error) => {
    controller.abort(error);
    throw error;
  });
  const inputHash = await fingerprint(input);
  signal.throwIfAborted();
  return {
    schema: 1,
    runId,
    at: new Date(start).toISOString(),
    elapsed: Math.round(performance.now() - before),
    provider: provider.name,
    model: provider.model,
    inputHash,
    documents: state.docs.map((d) => d.id),
    direct,
    harness,
  };
}
