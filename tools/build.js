// One self-contained static directory for GitHub Pages. No server or credential files.
import { mkdir, copyFile, cp, writeFile } from 'node:fs/promises';
const root = new URL('../', import.meta.url);
export async function build() {
  const dist = new URL('dist/', root);
  await mkdir(new URL('src/', dist), { recursive: true });
  await cp(new URL('public/', root), dist, { recursive: true });
  for (const file of ['case', 'ledger', 'materials', 'live', 'agent']) {
    const path = 'src/' + file + '.js';
    await copyFile(new URL(path, root), new URL(path, dist));
  }
  await writeFile(new URL('.nojekyll', dist), '');
}
if (import.meta.main) await build();
