import { resolveCase, fingerprint, inputFor } from './src/case.js';
import { readRun, verifyRun } from './src/live.js';
import { $, dual, btn, github } from './ui.js';
import { header, overview } from './overview.js?v=3';
import { explain } from './workflow.js';
import { renderDemo } from './demo.js?v=3';
import { renderDetails } from './details.js?v=3';

const local = ['127.0.0.1', 'localhost'].includes(location.hostname);
const API = local ? '' : 'https://loan-proof-api.paroniriaa.workers.dev';
// A comparison uses one provider from start to finish. Local deployments use
// their own server configuration and never send cloud model preferences.
let selected = local ? '' : 'gemini';
const main = $('main'),
  dialog = $('dialog');
let en = false;
try {
  en = localStorage.getItem('loan-proof-lang') === 'en';
} catch {}
let stage = 1,
  demo = false,
  currentTab = '',
  cursor = '',
  returnFocusId = '',
  active;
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
let session = initial();

function sourceLabel() {
  const t = dual(en);
  if (session.error) return t('本次未完成', 'Incomplete');
  if (session.replay) return t('实测回放', 'Recording');
  if (session.busy)
    return session.caseAction ? t('检查操作', 'Verifying action') : t('实时推理中', 'Running live');
  if (!session.run) return t('待启动', 'Ready');
  return local ? t('本地实测', 'Local run') : t('实时推理', 'Live run');
}
function errorText(code) {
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
  if (session.busy)
    $('inside')
      .querySelectorAll('[data-action="replay"]')
      .forEach((b) => (b.disabled = true));
  $('inside')
    .querySelector('.section-header')
    .insertAdjacentHTML('beforeend', btn('language', en ? '中文' : 'EN', 'link'));
}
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
function updateClock() {
  const clock = $('elapsed');
  if (!clock) return;
  const elapsed = Math.floor((performance.now() - session.began) / 1000);
  clock.textContent = elapsed + ' s';
  const button = $('switch-model');
  if (button) button.hidden = elapsed < 8;
}
function draw() {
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
    const top = dialog.scrollTop;
    detailContent();
    dialog.scrollTop = top;
  }
}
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
function clear() {
  active?.abort();
  active = null;
  session = initial();
  cursor = '';
}
function navigate() {
  dialog.close();
  const page = location.hash.slice(1);
  if (demo !== (page === 'demo')) clear();
  demo = page === 'demo';
  layout();
  if (['workflow', 'stack'].includes(page)) $(page).scrollIntoView();
  else window.scrollTo(0, 0);
}
async function post(path, actions, signal, english) {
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
  let queue = Promise.resolve(),
    earliest = 0;
  const spacing = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 480;
  const show = (e) => {
    if (signal.aborted || session !== s) return;
    s.visible.push(e);
    draw();
  };
  return {
    receive(e) {
      if (signal.aborted || session !== s) return;
      s.events.push(e);
      if (e.type === 'done' || e.type === 'error') return;
      if (e.side === 'direct' || e.type === 'start' || e.phase === 'select') return show(e);
      queue = queue.then(async () => {
        if (signal.aborted) return;
        const delay = earliest - performance.now();
        if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
        show(e);
        if (['tool-result', 'gate'].includes(e.type)) earliest = performance.now() + spacing;
      });
    },
    finish: () => queue,
  };
}

async function start(actions, replay = false) {
  active?.abort();
  active = new AbortController();
  const owner = active,
    signal = AbortSignal.any([owner.signal, AbortSignal.timeout(95000)]);
  const english = en;
  const snapshot = resolveCase(actions);
  const s = (session = { ...initial(), ...snapshot, actions, replay, busy: true });
  const delivery = presenter(s, signal);
  s.began = performance.now();
  // Local wait time includes network latency. Never substitute it for a
  // server event time or rerender the whole comparison on timer ticks.
  const timer = replay
    ? undefined
    : setInterval(() => {
        if (session === s && !signal.aborted) updateClock();
      }, 500);
  cursor = '';
  draw();
  try {
    let run;
    if (replay) {
      const hash = await fingerprint(inputFor(s.state));
      const res = await fetch('./runs/' + hash + '.json', { signal });
      run = await verifyRun(await res.json(), snapshot);
    } else {
      const response = await post('live', actions, signal, english);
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
  const s = session;
  const path = [...s.actions, action];
  const expected = resolveCase(path);
  s.caseAction = true;
  s.busy = true;
  draw();
  try {
    if (!s.replay) {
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
document.addEventListener('change', (e) => {
  if (!demo || local || session.busy || session.run || e.target.id !== 'model-choice') return;
  if (!['gemini', 'glm'].includes(e.target.value)) return;
  selected = e.target.value;
});
document.addEventListener('click', (e) => {
  if (e.target === dialog) return dialog.close();
  const b = e.target.closest('[data-action]');
  if (!b || b.disabled) return;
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
  if (['start', 'retry', 'replay'].includes(a)) return start(session.actions, a === 'replay');
  if (!session.run) return;
  if (['trySubmit', 'sign'].includes(a)) return transition(a);
  if (['july', 'partial'].includes(a)) return start([a], session.replay);
  if (['addReceipt', 'addStatement', 'withdraw'].includes(a))
    return start([...session.actions, a], session.replay);
});
window.addEventListener('hashchange', navigate);
navigate();
