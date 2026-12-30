import { callTool } from './agent.js';
import { fingerprint, inputFor } from './case.js';
import { audit } from './ledger.js';

// Classify a failed model run, exhausted quota or invalid record for the UI.
function failure(code = 'invalid') {
  return Object.assign(new Error(code === 'model' ? 'Model run failed' : 'Invalid run'), { code });
}

// Stop the current comparison as soon as a verification condition fails.
function check(condition) {
  if (!condition) throw failure();
}

// Require nonblank strings for model names, provider labels and answers.
const text = (s) => typeof s === 'string' && !!s.trim();
// Keep run and tool-call identifiers in the bounded format accepted by the stream.
const id = (s) => text(s) && /^[A-Za-z0-9_.:-]{1,160}$/.test(s);
// Elapsed milliseconds may be fractional but must be finite and nonnegative.
const duration = (n) => Number.isFinite(n) && n >= 0;
// Preserve null for unavailable token counts and reject negative or fractional counts.
const tokens = (n) => n === null || (Number.isSafeInteger(n) && n >= 0);
// Distinguish JSON objects from arrays and null before checking their fields.
const record = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// JSON omits undefined fields (for example the opening balance has no wire ID).
// Compare values by name, independent of property order on the wire.
function same(a, b) {
  if (a === b) return true;
  // Array order identifies which documents and tool results belong together.
  if (Array.isArray(a))
    return Array.isArray(b) && a.length === b.length && a.every((v, i) => same(v, b[i]));
  if (!record(a) || !record(b)) return false;
  // Ignore properties omitted by JSON serialization on either side of the comparison.
  const keys = (v) => Object.keys(v).filter((k) => v[k] !== undefined);
  // Equal field counts and recursive value checks catch both extra and missing properties.
  const fields = keys(a);
  return (
    // Match keys by name while comparing nested values recursively.
    fields.length === keys(b).length && fields.every((k) => Object.hasOwn(b, k) && same(a[k], b[k]))
  );
}

// Restrict lookups to the current tool contracts and enforce who may start reconciliation.
function validateInvocation({ source, name, args }, previous) {
  check(record(args));
  if (source === 'policy') {
    check(name === 'reconcile_principal' && same(args, {}));
    // The policy step requires a successful model lookup earlier in this trace.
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
// Verify one completed invocation using the current local evidence and prior trace.
function validateTool(tool, state, previous) {
  check(record(tool) && previous.at(-1)?.source !== 'policy');
  validateInvocation(tool, previous);
  if (tool.source === 'model') {
    // Each model call must have a unique provider ID for this run.
    check(id(tool.id) && !previous.some((row) => row.id === tool.id));
    check(duration(tool.ms));
  } else {
    // Early recordings did not time the mandatory policy check.
    check(tool.ok === true && !Object.hasOwn(tool, 'id'));
    check(tool.ms === undefined || duration(tool.ms));
  }
  // Repeat the operation locally and require the same outcome, including known lookup errors.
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

// Check the final text and the number of provider calls expected for one branch.
function validateSide(side, count) {
  check(record(side) && text(side.answer) && Array.isArray(side.trace));
  check(Array.isArray(side.calls) && side.calls.length === count);
  // Validate each generation's timing and any token counts reported by the provider.
  for (const call of side.calls)
    check(record(call) && duration(call.ms) && tokens(call.input) && tokens(call.output));
}

// Verify both saved recordings and the final live result against the current case snapshot.
export async function verifyRun(run, snapshot) {
  check(record(run) && run.schema === 1 && id(run.runId));
  check(
    text(run.provider) && text(run.model) && text(run.at) && Number.isFinite(Date.parse(run.at)),
  );
  check(duration(run.elapsed) && same(snapshot.result, audit(snapshot.state)));
  // The document sequence and input digest must describe the same underlying evidence.
  check(
    same(
      run.documents,
      // Recover the expected document sequence from the local case.
      snapshot.state.docs.map((d) => d.id),
    ),
  );
  check(run.inputHash === (await fingerprint(inputFor(snapshot.state))));
  validateSide(run.direct, 1);
  validateSide(run.harness, 2);
  check(run.direct.trace.length === 0);
  // Only the guided branch has a trace. Its last tool must be the mandatory policy check.
  const { trace } = run.harness;
  check(trace.length >= 2 && trace.length <= 5 && trace.at(-1)?.source === 'policy');
  // Pass only earlier calls so each tool must satisfy the protocol as it stood at that point.
  for (const [i, tool] of trace.entries()) validateTool(tool, snapshot.state, trace.slice(0, i));
  return run;
}

// The direct answer can arrive while the tool path is still running, or last.
// The tool path itself has one ordered sequence and one mandatory policy check.
function protocol(snapshot) {
  // Anchor the run at start, pair a pending call with its result and keep both answers for done.
  let start, pending, direct, harness;
  // Track the next permitted protocol phase independently of the direct answer's arrival.
  let next = 'start';
  // Event timestamps can tie when checks finish together but cannot move backwards.
  let lastTime = 0;
  // Store validated results in order for comparison with the final run.
  const trace = [];
  // Validate each event against the state left by the preceding events in this response.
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
      // Match the result to its pending source, name and arguments before recomputing it.
      const { tool } = event;
      check(next === 'tool-result' && record(tool));
      check(tool.source === pending.source && tool.name === pending.name);
      check(same(tool.args, pending.args));
      validateTool(tool, snapshot.state, trace);
      trace.push(tool);
      next = tool.source === 'policy' ? 'gate' : 'tool-start';
    } else if (event.type === 'gate') {
      // Compare the incoming gate to the snapshot's review flags and issue codes.
      const { eligible, canSubmit, approvalValid, issues } = snapshot.result;
      check(next === 'gate' && event.eligible === eligible && event.canSubmit === canSubmit);
      check(
        event.approvalValid === approvalValid &&
          same(
            event.issues,
            // Compare the ordered issue codes independently of translated messages.
            issues.map((i) => i.code),
          ),
      );
      next = 'explain';
    } else {
      // The completed summary must agree with the provider, answers and tools already shown.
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

// Read one newline-delimited comparison and return it only after a clean end of stream.
export async function readRun(response, snapshot, onEvent = () => {}) {
  check(response?.body && !response.body.locked);
  // Hold the response's read lock until completion or cancellation.
  const reader = response.body.getReader();
  // Preserve split UTF-8 characters across chunks and reject malformed input.
  const decoder = new TextDecoder('utf-8', { fatal: true });
  // A fresh protocol instance keeps unrelated runs from sharing validation state.
  const validate = protocol(snapshot);
  // Save the unfinished JSON line until a later chunk supplies its newline.
  let partial = '';
  // Bound raw bytes across the entire response, including any unterminated final line.
  let bytes = 0;
  // Keep the verified run pending until the reader confirms there is no trailing data.
  let completed;
  try {
    while (true) {
      // Each read yields a byte chunk or the end marker, independent of JSON line boundaries.
      const { done, value } = await reader.read();
      if (done) break;
      // Bounded synthetic case. Do not accumulate an unterminated response.
      bytes += value.byteLength;
      check(bytes <= 1024 * 1024);
      // Append newly decoded text to the previous fragment before splitting complete event lines.
      const lines = (partial + decoder.decode(value, { stream: true })).split('\n');
      partial = lines.pop();
      // Reject anything after the terminal record, even within the same network chunk.
      for (const line of lines) {
        check(!completed);
        // Check the event's structure and ordering before delivering a copy to the UI.
        const event = JSON.parse(line);
        validate(event);
        if (event.type === 'done') completed = await verifyRun(event.run, snapshot);
        onEvent(structuredClone(event));
        if (event.type === 'error') throw failure(event.code === 'quota' ? 'quota' : 'model');
      }
    }
    // Require a verified terminal record, a final newline and no undecoded bytes.
    check(completed && !partial && !decoder.decode());
    return completed;
  } catch (error) {
    // Ignore a failed cancellation so the caller still receives the original verification error.
    reader.cancel().catch(() => {});
    if (error?.name === 'AbortError' || ['model', 'quota'].includes(error?.code)) throw error;
    throw failure();
  } finally {
    reader.releaseLock();
  }
}
