// Build offline records from actual model calls. The GUI always labels replay.
import { mkdir, writeFile } from 'node:fs/promises';
import { runtime } from '../server/provider.js';
import { compare } from '../src/agent.js';
import { resolveCase, ROUTES, fingerprint, inputFor } from '../src/case.js';
// Prepare the configured model provider for comparisons run in this process.
const provider = await runtime(process.env);
// An optional review service can run the same comparison via HTTP.
const base = process.env.REVIEW_ORIGIN;
// Write the recordings where the static site can load them for manual replay.
const out = new URL('../public/runs/', import.meta.url);
await mkdir(out, { recursive: true });
// Record each distinct input once. Signing and withdrawal reuse existing document sets.
for (const key of ['initial', 'receipt', 'complete', 'july', 'partial']) {
  // Rebuild the local state from the same action sequence sent to the review endpoint.
  const actions = ROUTES[key],
    { state } = resolveCase(actions);
  // Choose between a remote review and a direct comparison with the configured provider.
  const run = base
    // Send only the actions and reject unsuccessful responses before decoding the run.
    ? await fetch(base + '/api/review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ actions }),
      }).then(async (r) => {
        // Decode only successful responses so API errors cannot become replay files.
        if (!r.ok) throw Error('Review returned ' + r.status);
        return r.json();
      })
    : await compare(provider, state);
  // Require both answers, a successful model lookup and a matching local input fingerprint.
  if (
    !run.direct?.answer ||
    !run.harness?.answer ||
    // Keep a recording only if the model itself successfully used a lookup.
    !run.harness.trace.some((t) => t.ok && t.source === 'model') ||
    run.inputHash !== (await fingerprint(inputFor(state)))
  )
    throw Error('未获得同一批材料可验证的调用记录');
  // Print the tool names and both original replies for inspection before publication.
  console.log(
    key,
    run.model,
    run.elapsed,
    // Print the tool sequence in the order it was executed.
    run.harness.trace.map((t) => t.name).join(', '),
    run.direct.answer,
    run.harness.answer,
  );
  // Replace the recording for this input immediately, even if a later case fails.
  await writeFile(new URL(run.inputHash + '.json', out), JSON.stringify(run, null, 2) + '\n');
}
