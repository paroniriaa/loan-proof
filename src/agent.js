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
      dateKind: e.label.includes('申请') ? '申请日' : e.label.includes('期初') ? '基准日' : '结算日',
      counted: e.included,
      change: e.included ? money(e.signedAmount) : null,
      reason: e.reason,
    })),
    issues: r.issues.map((i) => i.message),
  };
}

const SYS =
  '你是银行贷款凭证复核员。仅依据给定虚构原件与规则。最后用简洁自然的中文纯文本回复，不用标题、Markdown、表格或推理过程。先逐笔核对放还款银行记录和日期，再查是否提供覆盖六月全月的银行贷款明细及期末数。注意五月明细不能当成六月明细。先报凭证推算的本金与差额，再说明缺件或可否提交。共不超过100个汉字。';
const models = ['direct', 'harness'];
function parse(call) {
  if (typeof call !== 'string') return call ?? {};
  try {
    return JSON.parse(call || '{}');
  } catch {
    return null;
  }
}
async function ask(provider, context, { signal, controller }) {
  signal.throwIfAborted();
  const before = Date.now();
  try {
    const reply = await provider.complete({ ...context, signal });
    // Some providers can still deliver a response after cancellation.
    signal.throwIfAborted();
    if (context.mode === 'none' && (!reply.content?.trim() || reply.tool_calls?.length))
      throw Error('模型没有返回有效答复');
    const count = reply.usage;
    return {
      reply,
      stats: {
        ms: Date.now() - before,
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
  const instruction = withTools
    ? ' 你必须使用一次原生函数调用。若有提款申请，优先按申请编号追查实际放款，否则查阅本息分项。一次只发出一个工具调用。禁止输出伪代码。再依据系统返回的独立复算结果作答。'
    : '';
  const messages = [
    { role: 'system', content: SYS + instruction },
    { role: 'user', content: input },
  ];
  if (withTools) {
    const { reply, stats } = await ask(
      provider,
      { messages, tools: TOOLS.slice(0, 2), mode: 'required' },
      run,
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
    messages.push({
      role: 'assistant',
      content: reply.content || null,
      tool_calls: normalized,
      ...(reply.geminiParts ? { geminiParts: reply.geminiParts } : {}),
    });
    for (const t of normalized) {
      const args = parse(t.function.arguments),
        name = t.function.name,
        started = performance.now();
      let result,
        ok = true;
      try {
        if (name === 'reconcile_principal') throw Error('复算仅由规则引擎触发');
        result = callTool(state, name, args);
      } catch (e) {
        ok = false;
        result = { error: e.message };
      }
      trace.push({
        source: 'model',
        id: t.id,
        name,
        args,
        ok,
        result,
        ms: +(performance.now() - started).toFixed(2),
      });
      messages.push({ role: 'tool', tool_call_id: t.id, name, content: JSON.stringify(result) });
    }
    if (!trace.some((t) => t.ok)) throw Error('模型请求的工具均被拒绝，未使用未经核实的数据');
    // Never rely on the model to request the business checks or to approve anything.
    const check = callTool(state, 'reconcile_principal', {});
    trace.push({ source: 'policy', name: 'reconcile_principal', args: {}, ok: true, result: check });
    messages.push({
      role: 'user',
      content:
        '强制独立复算结果：' +
        JSON.stringify(check) +
        '。以上复算结果为准。请只把本次的 calculated、gap 和 issues 转述成中文，不额外推测缺失材料。金额单位万元。若无问题说明可以提交。有整月明细时不要说缺明细。',
    });
  }
  const { reply, stats } = await ask(provider, { messages, tools: [], mode: 'none' }, run);
  calls.push(stats);
  return { answer: reply.content.trim(), trace, calls };
}
export async function compare(provider, state, signal = AbortSignal.timeout(85000)) {
  const input = inputFor(state);
  const start = Date.now();
  // A paired experiment is unusable if either side fails. Stop the sibling
  // request and prevent any subsequent calls without aborting the caller.
  const controller = new AbortController();
  const run = { controller, signal: AbortSignal.any([signal, controller.signal]) };
  const [direct, harness] = await Promise.all(
    models.map((side) => runSide(provider, state, input, side, run)),
  ).catch((error) => {
    controller.abort(error);
    throw error;
  });
  return {
    schema: 1,
    runId: crypto.randomUUID(),
    at: new Date(start).toISOString(),
    elapsed: Date.now() - start,
    provider: provider.name,
    model: provider.model,
    inputHash: await fingerprint(input),
    documents: state.docs.map((d) => d.id),
    direct,
    harness,
  };
}
