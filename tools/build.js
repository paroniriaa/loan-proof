// One self-contained static directory for GitHub Pages. No server or credential files.
import { mkdir, copyFile, cp, writeFile } from 'node:fs/promises';
// Resolve the repository from this module so the caller's working directory can vary.
const root = new URL('../', import.meta.url);
// Copy the public site and its browser dependencies without clearing previous output.
export async function build() {
  // Create the shared source directory alongside the static files in dist.
  const dist = new URL('dist/', root);
  await mkdir(new URL('src/', dist), { recursive: true });
  await cp(new URL('public/', root), dist, { recursive: true });
  // Only these shared modules accompany the full public tree, including recorded runs.
  for (const file of ['case', 'ledger', 'materials', 'live', 'agent']) {
    // Preserve the relative import path used by each browser module.
    const path = 'src/' + file + '.js';
    await copyFile(new URL(path, root), new URL(path, dist));
  }
  // Tell Pages to serve the copied files without a Jekyll build.
  await writeFile(new URL('.nojekyll', dist), '');
}
// Allow other scripts to import build without immediately writing files.
if (import.meta.main) await build();
