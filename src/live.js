import { callTool } from './agent.js';
import { fingerprint, inputFor } from './case.js';
import { audit } from './ledger.js';

function failure(code = 'invalid') {
  return Object.assign(new Error(code === 'model' ? 'Model run failed' : 'Invalid run'), { code });
}

function check(condition) {
  if (!condition) throw failure();
}

const text = (s) => typeof s === 'string' && !!s.trim();
const id = (s) => text(s) && /^[A-Za-z0-9_.:-]{1,160}$/.test(s);
const duration = (n) => Number.isFinite(n) && n >= 0;
const tokens = (n) => n === null || (Number.isSafeInteger(n) && n >= 0);
const record = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// JSON omits undefined fields (for example the opening balance has no wire ID).
// Compare values by name, independent of property order on the wire.
function same(a, b) {
  if (a === b) return true;
  if (Array.isArray(a))
    return Array.isArray(b) && a.length === b.length && a.every((v, i) => same(v, b[i]));
  if (!record(a) || !record(b)) return false;
  const keys = (v) => Object.keys(v).filter((k) => v[k] !== undefined);
  const fields = keys(a);
  return (
    fields.length === keys(b).length && fields.every((k) => Object.hasOwn(b, k) && same(a[k], b[k]))
  );
}

function validateInvocation({ source, name, args }, previous) {
  check(record(args));
  if (source === 'policy') {
    check(name === 'reconcile_principal' && same(args, {}));
    check(previous.some((row) => row.source === 'model' && row.ok));
    return;
  }
  check(source === 'model' && previous.length < 4);
  if (name === 'trace_drawdown') {
    check(text(args.application_id) && /^R-\d{1,38}$/.test(args.application_id));
    check(same(args, { application_id: args.application_id }));
  } else {
    check(name === 'read_loan_document' && text(args.document_id));
    check(/^M\d{1,39}$/.test(args.document_id));
    check(same(args, { document_id: args.document_id }));
  }
}

// Never use amounts reported by the model as a substitute for local tool results.
function validateTool(tool, state, previous) {
  check(record(tool) && previous.at(-1)?.source !== 'policy');
  validateInvocation(tool, previous);
  if (tool.source === 'model') {
    check(id(tool.id) && !previous.some((row) => row.id === tool.id));
    check(duration(tool.ms));
  } else {
    // Early recordings did not time the mandatory policy check.
    check(tool.ok === true && !Object.hasOwn(tool, 'id'));
    check(tool.ms === undefined || duration(tool.ms));
  }
  let result;
  try {
    result = callTool(state, tool.name, tool.args);
  } catch (error) {
    check(tool.source === 'model' && tool.ok === false);
    check(same(tool.result, { error: error.message }));
    return;
  }
  check(tool.ok === true && same(tool.result, result));
}

function validateSide(side, count) {
  check(record(side) && text(side.answer) && Array.isArray(side.trace));
  check(Array.isArray(side.calls) && side.calls.length === count);
  for (const call of side.calls)
    check(record(call) && duration(call.ms) && tokens(call.input) && tokens(call.output));
}

export async function verifyRun(run, snapshot) {
  check(record(run) && run.schema === 1 && id(run.runId));
  check(
    text(run.provider) && text(run.model) && text(run.at) && Number.isFinite(Date.parse(run.at)),
  );
  check(duration(run.elapsed) && same(snapshot.result, audit(snapshot.state)));
  check(
    same(
      run.documents,
      snapshot.state.docs.map((d) => d.id),
    ),
  );
  check(run.inputHash === (await fingerprint(inputFor(snapshot.state))));
  validateSide(run.direct, 1);
  validateSide(run.harness, 2);
  check(run.direct.trace.length === 0);
  const { trace } = run.harness;
  check(trace.length >= 2 && trace.length <= 5 && trace.at(-1)?.source === 'policy');
  for (const [i, tool] of trace.entries()) validateTool(tool, snapshot.state, trace.slice(0, i));
  return run;
}

// The direct answer can arrive while the tool path is still running, or last.
// The tool path itself has one ordered sequence and one mandatory policy check.
function protocol(snapshot) {
  let start, pending, direct, harness;
  let next = 'start';
  let lastTime = 0;
  const trace = [];
  return (event) => {
    check(record(event) && duration(event.ms) && event.ms >= lastTime);
    lastTime = event.ms;
    if (!start) {
      check(event.type === 'start' && id(event.runId) && text(event.model) && text(event.provider));
      start = event;
      next = 'answer';
      return;
    }
    check(event.runId === start.runId);
    if (event.type === 'error') {
      check(text(event.message));
      return;
    }
    if (event.type === 'request') {
      check(event.phase === next);
      if (next === 'answer') {
        check(event.side === 'direct');
        next = 'select';
      } else {
        check(event.side === 'harness' && (next === 'select' || next === 'explain'));
        next = next === 'select' ? 'tool-start' : 'harness-answer';
      }
    } else if (event.type === 'answer') {
      check(text(event.answer));
      if (event.side === 'direct') {
        check(!direct && next !== 'answer' && next !== 'select');
        direct = event.answer;
      } else {
        check(event.side === 'harness' && next === 'harness-answer');
        harness = event.answer;
        next = 'done';
      }
    } else if (event.type === 'tool-start') {
      check(next === 'tool-start');
      validateInvocation(event, trace);
      pending = event;
      next = 'tool-result';
    } else if (event.type === 'tool-result') {
      const { tool } = event;
      check(next === 'tool-result' && record(tool));
      check(tool.source === pending.source && tool.name === pending.name);
      check(same(tool.args, pending.args));
      validateTool(tool, snapshot.state, trace);
      trace.push(tool);
      next = tool.source === 'policy' ? 'gate' : 'tool-start';
    } else if (event.type === 'gate') {
      const { eligible, canSubmit, approvalValid, issues } = snapshot.result;
      check(next === 'gate' && event.eligible === eligible && event.canSubmit === canSubmit);
      check(
        event.approvalValid === approvalValid &&
          same(
            event.issues,
            issues.map((i) => i.code),
          ),
      );
      next = 'explain';
    } else {
      const { run } = event;
      check(event.type === 'done' && next === 'done' && direct && record(run));
      check(
        run.runId === start.runId && run.provider === start.provider && run.model === start.model,
      );
      check(run.direct?.answer === direct && run.harness?.answer === harness);
      check(same(trace, run.harness.trace));
    }
  };
}

export async function readRun(response, snapshot, onEvent = () => {}) {
  check(response?.body && !response.body.locked);
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const validate = protocol(snapshot);
  let partial = '';
  let bytes = 0;
  let completed;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      // Bounded synthetic case. Do not accumulate an unterminated response.
      bytes += value.byteLength;
      check(bytes <= 1024 * 1024);
      const lines = (partial + decoder.decode(value, { stream: true })).split('\n');
      partial = lines.pop();
      for (const line of lines) {
        check(!completed);
        const event = JSON.parse(line);
        validate(event);
        if (event.type === 'done') completed = await verifyRun(event.run, snapshot);
        onEvent(structuredClone(event));
        if (event.type === 'error') throw failure(event.code === 'quota' ? 'quota' : 'model');
      }
    }
    check(completed && !partial && !decoder.decode());
    return completed;
  } catch (error) {
    reader.cancel().catch(() => {});
    if (error?.name === 'AbortError' || ['model', 'quota'].includes(error?.code)) throw error;
    throw failure();
  } finally {
    reader.releaseLock();
  }
}
