import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { ROUTES, resolveCase, fingerprint, inputFor, money } from '../src/case.js';
import { callTool } from '../src/agent.js';

// Isolate the effect of settling 480 of the requested 500 on the calculated principal.
test('changing only a bank receipt changes the computed amount, never the submission policy', () => {
  // Rebuild the full and partial disbursements with identical earlier documents.
  const { state: a, result: full } = resolveCase(ROUTES.receipt);
  // The second case keeps the same file IDs and reduces the settled amount.
  const { state: b, result: part } = resolveCase(ROUTES.partial);
  assert.deepEqual(a.docs.slice(0, -1), b.docs.slice(0, -1));
  assert.equal(full.calculated - part.calculated, 20_000_000);
  assert.equal(money(part.gap), '20');
  assert.equal(part.canSubmit, false);
});
// Check every named route, including those that reuse a recording after a workflow change.
for (const [name, path] of Object.entries(ROUTES)) {
  // A bundled run should remain reproducible from the current evidence and tool code.
  test('offline evidence is bound to input and rechecks against live rules / ' + name, async () => {
    // Rebuild the active documents and the independent ledger result.
    const { state, result } = resolveCase(path);
    // Locate the saved run by hashing the exact question, rules and document extracts.
    const hash = await fingerprint(inputFor(state));
    // Load the recording whose filename matches the current question, rules and evidence.
    const run = JSON.parse(
      await readFile(new URL('../public/runs/' + hash + '.json', import.meta.url), 'utf8'),
    );
    assert.equal(run.inputHash, hash);
    assert(run.model && run.direct.answer && run.harness.answer);
    // Require a successful model lookup in addition to the system's own calculation.
    assert(run.harness.trace.some((t) => t.ok && t.source === 'model'));
    // Rerun each successful tool and normalize its result to the JSON representation on disk.
    for (const t of run.harness.trace.filter((t) => t.ok)) {
      assert.deepEqual(t.result, JSON.parse(JSON.stringify(callTool(state, t.name, t.args))));
    }
    assert.equal(run.harness.trace.at(-1).result.calculated, money(result.calculated));
  });
}
