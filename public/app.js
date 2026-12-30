import { resolveCase, fingerprint, inputFor } from './src/case.js';
import { readRun, verifyRun } from './src/live.js';
import { $, dual, btn, github } from './ui.js';
import { header, overview } from './overview.js?v=3';
import { explain } from './workflow.js';
import { renderDemo } from './demo.js?v=3';
import { renderDetails } from './details.js?v=3';

// Use same-origin requests on the two loopback hosts and the Worker endpoint elsewhere.
const local = ['127.0.0.1', 'localhost'].includes(location.hostname);
// An empty base keeps local requests on the page's own port.
const API = local ? '' : 'https://loan-proof-api.paroniriaa.workers.dev';
// A comparison uses one provider from start to finish. Local deployments use
// their own server configuration and never send cloud model preferences.
let selected = local ? '' : 'gemini';
// Keep the main container and modal mounted while their contents change.
const main = $('main'),
  dialog = $('dialog');
// Default to Chinese when the browser has no saved preference or blocks storage access.
let en = false;
try {
  en = localStorage.getItem('loan-proof-lang') === 'en';
} catch {}
// Start on the second workflow stage. The URL decides whether to show the demo.
let stage = 1,
  demo = false,
  // Remember the open view, its file or term key and the button to refocus on close.
  currentTab = '',
  cursor = '',
  returnFocusId = '',
  // The current controller lets navigation or a new comparison cancel pending work.
  active;
// Rebuild the initial case with separate lists for received events and those already on screen.
const initial = () => ({
  ...resolveCase([]),
  actions: [],
  run: null,
  events: [],
  visible: [],
  replay: false,
  busy: false,
  showBlock: false,
  caseAction: false,
  error: '',
});
// Replacing the session also invalidates callbacks that still hold the previous object.
let session = initial();

// Describe the source of the current result, including recordings and unfinished operations.
function sourceLabel() {
  // Pick the status wording in the current interface language.
  const t = dual(en);
  if (session.error) return t('本次未完成', 'Incomplete');
  if (session.replay) return t('实测回放', 'Recording');
  if (session.busy)
    return session.caseAction ? t('检查操作', 'Verifying action') : t('实时推理中', 'Running live');
  if (!session.run) return t('待启动', 'Ready');
  return local ? t('本地实测', 'Local run') : t('实时推理', 'Live run');
}
// Map known failure codes to recovery instructions without displaying raw service errors.
function errorText(code) {
  // Translate errors when drawing the page so a language change also updates an existing alert.
  const t = dual(en);
  return (
    {
      invalid: t(
        '运行记录与本版证据不一致，已暂停流转。',
        'This run could not be verified against the current version. Workflow paused.',
      ),
      limit: t('请求过于频繁，请一分钟后再试。', 'Too many requests. Please retry in a minute.'),
      quota: t(
        '当前模型额度或速率受限。请切换模型重新运行，或稍后再试。',
        'Model quota or rate limit reached. Switch models for a new run or try later.',
      ),
      model: t(
        '本轮模型调用未完成，结果不会用于提交。',
        'Inference did not finish. This run cannot be used for submission.',
      ),
      network: t(
        '服务未确认本次操作，请检查连接后重试。',
        'The server did not confirm this action. Check your connection and retry.',
      ),
      timeout: t('推理超时，请稍后再试。', 'The run timed out. Please try again.'),
    }[code] || ''
  );
}
// Render the current term or case details inside the same dialog.
function detailContent() {
  if (currentTab === 'explain') {
    $('inside').innerHTML = explain(cursor, en);
  } else {
    $('inside').innerHTML = renderDetails({
      ...session,
      tab: currentTab,
      cursor,
      en,
      source: sourceLabel(),
      local,
    });
    if (!demo) $('inside').querySelector('.evidence-tabs').hidden = true;
  }
  // Disable every replay control while a comparison or case update is in progress.
  if (session.busy)
    $('inside')
      .querySelectorAll('[data-action="replay"]')
      // Include controls created by the most recent dialog redraw.
      .forEach((b) => (b.disabled = true));
  $('inside')
    .querySelector('.section-header')
    .insertAdjacentHTML('beforeend', btn('language', en ? '中文' : 'EN', 'link'));
}
// Open at the top and retain the current selection unless the caller supplies a new key.
function openTab(tab, id = '') {
  currentTab = tab;
  cursor = id || cursor;
  detailContent();
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
  if (!demo && tab === 'docs') {
    $('inside').querySelector('.tabs .active').focus({ preventScroll: true });
  }
}
// A language change replaces the original button, so native focus restoration alone is insufficient.
dialog.addEventListener('close', () => {
  if (dialog.open) return;
  if (!demo && returnFocusId) $(returnFocusId)?.focus({ preventScroll: true });
  returnFocusId = '';
});
// Update the live wait indicator without rebuilding either comparison panel.
function updateClock() {
  // The elapsed-time element exists only during a live model request.
  const clock = $('elapsed');
  if (!clock) return;
  // Count whole seconds on the browser clock, including time spent waiting for the network.
  const elapsed = Math.floor((performance.now() - session.began) / 1000);
  clock.textContent = elapsed + ' s';
  // Offer a full restart with the alternate model after eight seconds.
  const button = $('switch-model');
  if (button) button.hidden = elapsed < 8;
}
// Render only the events ready for the main view. The log can inspect the full event list.
function draw() {
  // Localize the footer and its action links on each redraw.
  const t = dual(en);
  main.innerHTML = demo
    ? renderDemo({
        ...session,
        events: session.visible,
        selected,
        local,
        en,
        source: sourceLabel(),
        failure: errorText(session.error),
      })
    : overview(en, stage);
  updateClock();
  $('footer').innerHTML =
    `<span>${t('仅使用虚构材料 · 内部复核演示', 'Synthetic records · Simulated internal review')}</span>
  ${demo ? '<span>' + t('金额单位　人民币万元', 'Amounts × CNY 10,000') + (session.events.length ? t('　·　时间从启动起算', ' · Times from start') : '') + '</span>' : ''}
  ${demo && session.run ? btn('history', t('操作记录', 'History'), 'link') : ''}
  <a href="${github}" target="_blank" rel="noreferrer">GitHub ↗</a>`;
  if (dialog.open && (currentTab === 'logs' || !session.busy)) {
    // Preserve the reader's scroll position when new events refresh an open dialog.
    const top = dialog.scrollTop;
    detailContent();
    dialog.scrollTop = top;
  }
}
// Apply page-wide language and navigation changes before drawing the current view.
function layout() {
  document.documentElement.lang = en ? 'en' : 'zh-CN';
  document.title =
    'Loan Proof · ' +
    dual(en)(
      demo ? '实时核验' : '融资材料智能核验',
      demo ? 'Live comparison' : 'Loan verification',
    );
  document.body.className = demo ? 'demo' : 'home';
  $('header').innerHTML = header(en, demo);
  draw();
}
// Stop pending requests and discard the case and document selection together.
function clear() {
  active?.abort();
  active = null;
  session = initial();
  cursor = '';
}
// Reset the case only when crossing between the overview and the demo.
function navigate() {
  dialog.close();
  // Read the hash without its leading marker so it can also serve as a section ID.
  const page = location.hash.slice(1);
  if (demo !== (page === 'demo')) clear();
  demo = page === 'demo';
  layout();
  if (['workflow', 'stack'].includes(page)) $(page).scrollIntoView();
  else window.scrollTo(0, 0);
}
// Send actions and language. Include a model preference only for cloud inference.
async function post(path, actions, signal, english) {
  // Leave the body unread so the caller can consume a live stream or a single case snapshot.
  const response = await fetch(API + '/api/' + path, {
    method: 'POST',
    cache: 'no-store',
    signal,
    headers: {
      'Content-Type': 'application/json',
      'Accept-Language': english ? 'en' : 'zh',
      ...(path === 'live' && selected ? { 'X-Loan-Model': selected } : {}),
    },
    body: JSON.stringify({ actions }),
  });
  if (!response.ok)
    throw Object.assign(new Error(), { code: response.status === 429 ? 'limit' : 'network' });
  return response;
}

// Keep original timestamps in the log. When several checks finish in a single
// packet, stagger only the visual reveal of those completed rows. Neither
// model waits on this, and the direct answer is always displayed immediately.
function presenter(s, signal) {
  // Chain pending rows in arrival order and track the earliest time the next one can appear.
  let queue = Promise.resolve(),
    earliest = 0;
  // Honor reduced motion by removing the pause between completed checks.
  const spacing = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 480;
  // Publish a row only while its original session still owns the view.
  const show = (e) => {
    if (signal.aborted || session !== s) return;
    s.visible.push(e);
    draw();
  };
  return {
    // Log each event. Terminal events stay in the log and direct answers skip the queue.
    receive(e) {
      if (signal.aborted || session !== s) return;
      s.events.push(e);
      if (e.type === 'done' || e.type === 'error') return;
      if (e.side === 'direct' || e.type === 'start' || e.phase === 'select') return show(e);
      // Serialize the remaining checks without delaying the response reader.
      queue = queue.then(async () => {
        if (signal.aborted) return;
        // Wait only for the unused part of the gap since the previous result or gate.
        const delay = earliest - performance.now();
        if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
        show(e);
        if (['tool-result', 'gate'].includes(e.type)) earliest = performance.now() + spacing;
      });
    },
    // Let the caller wait for queued rows before enabling the next action.
    finish: () => queue,
  };
}

// Run both paths against one case or load a recording for precisely the same input.
async function start(actions, replay = false) {
  active?.abort();
  active = new AbortController();
  // Keep this run's controller and combine manual cancellation with a 95-second deadline.
  const owner = active,
    signal = AbortSignal.any([owner.signal, AbortSignal.timeout(95000)]);
  // Freeze the request language even if the user switches the interface mid-run.
  const english = en;
  // Use one local audit as the reference for the entire comparison.
  const snapshot = resolveCase(actions);
  // Install a fresh session and bind its display queue to the same cancellation signal.
  const s = (session = { ...initial(), ...snapshot, actions, replay, busy: true });
  // Each run owns a presentation queue so late events cannot spill into a new session.
  const delivery = presenter(s, signal);
  s.began = performance.now();
  // Local wait time includes network latency. Never substitute it for a
  // server event time or rerender the whole comparison on timer ticks.
  const timer = replay
    ? undefined
    // Ignore timer ticks from work that has timed out or been replaced.
    : setInterval(() => {
        if (session === s && !signal.aborted) updateClock();
      }, 500);
  cursor = '';
  draw();
  try {
    // Both paths must supply a verified record before it can become the current result.
    let run;
    if (replay) {
      // Find the recording by its shared input hash and verify it against the local audit.
      const hash = await fingerprint(inputFor(s.state));
      // Fetch a saved result only when the user explicitly requests playback.
      const res = await fetch('./runs/' + hash + '.json', { signal });
      run = await verifyRun(await res.json(), snapshot);
    } else {
      // Validate the response stream against the same local case.
      const response = await post('live', actions, signal, english);
      // Reject an unexpected provider on the start event before forwarding events to the display.
      run = await readRun(response, snapshot, (event) => {
        if (
          event.type === 'start' &&
          selected &&
          event.provider !== (selected === 'gemini' ? 'Gemini' : 'Workers AI')
        )
          throw Object.assign(new Error(), { code: 'invalid' });
        delivery.receive(event);
      });
      await delivery.finish();
    }
    signal.throwIfAborted();
    if (session === s) s.run = run;
  } catch (e) {
    if (session !== s) return;
    // Check the abort reason before cancelling any remaining work for this failed run.
    const timeout = signal.reason?.name === 'TimeoutError';
    owner.abort();
    s.error = timeout
      ? 'timeout'
      : ['invalid', 'model', 'limit', 'quota'].includes(e.code)
        ? e.code
        : 'network';
    // Never promote an unverified partial stream to a completed comparison.
    s.visible = [];
  } finally {
    clearInterval(timer);
    if (session === s) {
      s.busy = false;
      draw();
    }
  }
}

// These actions change workflow state only. Never request an AI signature or
// treat a model's words as authority to create a task.
async function transition(action) {
  // Hold the original session while the server checks the proposed action.
  const s = session;
  // Replay the extended history locally to predict the complete state and audit.
  const path = [...s.actions, action];
  // Treat this locally reconstructed snapshot as the reference for the server response.
  const expected = resolveCase(path);
  s.caseAction = true;
  s.busy = true;
  draw();
  try {
    if (!s.replay) {
      // Allow 12 seconds for server confirmation. Replays use the local result.
      const response = await post(
        'case',
        path,
        AbortSignal.any([active.signal, AbortSignal.timeout(12000)]),
        en,
      );
      if (JSON.stringify(await response.json()) !== JSON.stringify(expected))
        throw Object.assign(Error(), { code: 'invalid' });
    }
    if (session !== s) return;
    Object.assign(s, expected, { actions: path, showBlock: expected.state.blocked });
  } catch (e) {
    // Discard failures from superseded requests so they cannot clear a newer result.
    if (session !== s) return;
    s.error = ['invalid', 'limit'].includes(e.code) ? e.code : 'network';
    s.run = null;
    s.visible = [];
  } finally {
    if (session === s) {
      s.busy = false;
      s.caseAction = false;
      draw();
    }
  }
}
// Accept only supported cloud model choices before the comparison starts.
document.addEventListener('change', (e) => {
  if (!demo || local || session.busy || session.run || e.target.id !== 'model-choice') return;
  if (!['gemini', 'glm'].includes(e.target.value)) return;
  selected = e.target.value;
});
// Delegate button clicks from both the main view and the dialog so redraws need no new handlers.
document.addEventListener('click', (e) => {
  if (e.target === dialog) return dialog.close();
  // Resolve clicks on nested text or SVG elements to the nearest enabled action button.
  const b = e.target.closest('[data-action]');
  if (!b || b.disabled) return;
  // Use the action name to route navigation, display changes and case updates.
  const a = b.dataset.action;
  if (a === 'language') {
    en = !en;
    try {
      localStorage.setItem('loan-proof-lang', en ? 'en' : 'zh');
    } catch {}
    layout();
    if (dialog.open) {
      if (session.busy && currentTab !== 'logs') detailContent();
      $('inside').querySelector('[data-action="language"]').focus({ preventScroll: true });
    } else {
      $('header').querySelector('[data-action="language"]').focus({ preventScroll: true });
    }
    return;
  }
  if (a === 'stage') {
    stage = Number(b.dataset.index);
    draw();
    document.querySelector('.station[aria-pressed="true"]').focus({ preventScroll: true });
    return;
  }
  if (a === 'close') return dialog.close();
  if (!demo && (a === 'sample' || a === 'explain')) {
    returnFocusId = b.id;
    return openTab(a === 'sample' ? 'docs' : 'explain', b.dataset.id || 'M01');
  }
  if (a === 'doc') return openTab('docs', b.dataset.id || 'M01');
  if (!demo) return;
  if (['logs', 'docs', 'evidence', 'history', 'source'].includes(a)) return openTab(a);
  if (dialog.open) dialog.close();
  if (a === 'reset') {
    clear();
    draw();
    window.scrollTo(0, 0);
    return;
  }
  if (
    a === 'switchModel' &&
    selected &&
    session.busy &&
    !session.replay &&
    !session.caseAction &&
    !b.hidden
  ) {
    selected = selected === 'gemini' ? 'glm' : 'gemini';
    return start(session.actions);
  }
  if (session.busy) return;
  if (a === 'back') {
    session.showBlock = false;
    draw();
    return;
  }
  window.scrollTo(0, 0);
  // Start or retry before requiring a complete record for subsequent case actions.
  if (['start', 'retry', 'replay'].includes(a)) return start(session.actions, a === 'replay');
  if (!session.run) return;
  if (['trySubmit', 'sign'].includes(a)) return transition(a);
  // Alternate samples replace the action history. File changes extend the current one.
  if (['july', 'partial'].includes(a)) return start([a], session.replay);
  if (['addReceipt', 'addStatement', 'withdraw'].includes(a))
    return start([...session.actions, a], session.replay);
});
window.addEventListener('hashchange', navigate);
navigate();
