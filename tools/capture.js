// Build offline records from actual model calls. The GUI always labels replay.
import { mkdir, writeFile } from 'node:fs/promises';
import { runtime } from '../server/provider.js';
import { compare } from '../src/agent.js';
import { resolveCase, ROUTES, fingerprint, inputFor } from '../src/case.js';
const provider = await runtime(process.env);
const base = process.env.REVIEW_ORIGIN;
const out = new URL('../public/runs/', import.meta.url);
await mkdir(out, { recursive: true });
for (const key of ['initial', 'receipt', 'complete', 'july', 'partial']) {
  const actions = ROUTES[key],
    { state } = resolveCase(actions);
  const run = base
    ? await fetch(base + '/api/review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ actions }),
      }).then(async (r) => {
        if (!r.ok) throw Error('Review returned ' + r.status);
        return r.json();
      })
    : await compare(provider, state);
  if (
    !run.direct?.answer ||
    !run.harness?.answer ||
    !run.harness.trace.some((t) => t.ok && t.source === 'model') ||
    run.inputHash !== (await fingerprint(inputFor(state)))
  )
    throw Error('未获得同一批材料可验证的调用记录');
  console.log(
    key,
    run.model,
    run.elapsed,
    run.harness.trace.map((t) => t.name).join(', '),
    run.direct.answer,
    run.harness.answer,
  );
  await writeFile(new URL(run.inputHash + '.json', out), JSON.stringify(run, null, 2) + '\n');
}
