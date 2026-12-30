// Look up a node by the ID shared with the page or the current view.
export const $ = (id) => document.getElementById(id);
// Encode each HTML delimiter in dynamic text and quoted attributes. Missing values render empty.
export const esc = (v) =>
  String(v ?? '').replace(
    /[&<>"']/g,
    // Encode both quote styles as well as delimiters that would start HTML markup.
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );

// Each icon name selects path commands in the same 24 by 24 coordinate system.
const icons = {
  reset: 'M3 11a9 9 0 1 1 2.5 7M3 4v7h7',
  chat: 'M6 4h12a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H9l-5 3v-4a3 3 0 0 1-2-3V7a3 3 0 0 1 3-3M8 11h.1M12 11h.1M16 11h.1',
  attention: 'M12 5v9m0 4.5v.15',
  check: 'm5 12 4 4L19 6',
  doc: 'M6 2h8l5 5v14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1M13 3v5h5M9 12h6M9 16h5',
  arrow: 'M3 12h17m-7-7 7 7-7 7',
  down: 'M12 4v16m-7-7 7 7 7-7',
  lock: 'M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0v3M12 14v3',
  shield: 'M12 2 3.5 5v6c0 5 3 8 8.5 11 5.5-3 8.5-6 8.5-11V5L12 2Zm-4 10 3 3 5-6',
  search: 'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0ZM16 16l5 5m-13-10.5 2 2 3-4',
  stack: 'M12 2 2 7l10 5 10-5L12 2ZM2 12l10 5 10-5M2 17l10 5 10-5',
  sum: 'M5 3h14v18H5zM5 9h14M9 13h.1M15 13h.1M9 17h.1M15 17h.1',
  globe: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM2 12h20M12 2c-5 5-5 15 0 20 5-5 5-15 0-20Z',
  upRight: 'M5 19 19 5M6 5h13v13',
  bolt: 'M14 2 4 14h7l-1 8 10-12h-7z',
  trace: 'M9 6h11M9 12h11M9 18h11M4 6h.5M4 12h.5M4 18h.5',
  user: 'M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21v-2c0-6 16-6 16 0v2',
  chevron: 'm9 5 7 7-7 7',
  git: 'M9 22v-4c-4 1-4-2-6-2m12 6v-3.6c0-1-.3-1.6-.8-2 3-.4 6-1.5 6-6.6a5 5 0 0 0-1.4-3.6c.2-.8.4-2.1-.2-3.9-1.7-.2-3.3.8-4 1.3a14 14 0 0 0-5.2 0c-1-.6-2.7-1.5-4.1-1.3a6 6 0 0 0-.1 3.9 5 5 0 0 0-1.4 3.6c0 5.1 3 6.2 6 6.6-.5.4-.8 1-.8 2',
};
// Use the surrounding text color and leave the accessible name to the control.
export const icon = (k) =>
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="' +
  icons[k] +
  '"/></svg>';
// Delegate clicks via data-action. Callers must escape dynamic labels and attributes.
export const btn = (action, text, cls = 'plain', extra = '') =>
  '<button type="button" class="' +
  cls +
  '" data-action="' +
  action +
  '" ' +
  extra +
  '>' +
  text +
  '</button>';
// Capture the current language once so each call can choose between paired labels.
export const dual = (en) => (zh, english) => (en ? english : zh);
// Keep the header and footer links pointed at the same project.
export const github = 'https://github.com/paroniriaa/loan-proof';
