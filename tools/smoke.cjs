// Browser regression check for a running local server or published Pages URL.
// Use a clean Playwright context; no installed-browser profiles or credentials.
const { chromium } = require('playwright');
const { strict: assert } = require('node:assert');
const { mkdirSync } = require('node:fs');
const base = process.argv[2] || 'http://127.0.0.1:8787/';
const tag = new URL(base).hostname.split('.')[0];
const out = 'artifacts/' + tag;
mkdirSync(out, { recursive: true });
(async () => {
  const browser = await chromium.launch({
    headless: true,
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
  });
  try {
    const p = await browser.newPage({ viewport: { width: 1360, height: 765 }, locale: 'zh-CN' });
    const errors = [],
      responses = [],
      runs = [];
    p.on('pageerror', (e) => {
      errors.push(e.message);
      console.error(e.message);
    });
    p.on('requestfailed', (req) =>
      console.log('failed request', req.url().split('?')[0], req.failure()?.errorText),
    );
    p.on('response', async (res) => {
      if (res.url().includes('/api/')) {
        if (res.request().method() === 'OPTIONS') return;
        responses.push(res.status());
        if (res.url().endsWith('/review') && res.ok()) {
          const body = await res.json();
          assert(body.harness.trace.some((t) => t.ok && t.source === 'model'));
          assert(body.harness.trace.some((t) => t.ok && t.source === 'policy'));
          runs.push(body);
          console.log(
            'review',
            res.headers()['x-run-cache'] || 'local',
            body.harness.trace.map((t) => t.name).join(' → '),
            body.harness.answer,
          );
        }
      }
      if (res.status() >= 400) console.log('http', res.status(), res.url().split('?')[0]);
    });
    const button = (act) => p.locator('[data-action="' + act + '"]:visible').last();
    const click = async (act) => button(act).click({ timeout: 15000 });
    async function ready(act, expect, shot) {
      await p.waitForFunction(
        (a) =>
          (document.querySelector('[data-action="' + a + '"]:enabled') &&
            document.querySelector('main .primary:enabled')) ||
          (document.querySelector('[data-action="retry"]') &&
            !document.body.innerText.includes('正在核对版本')),
        act,
        { timeout: 99000 },
      );
      const text = await p.locator('main').innerText();
      if (!(await button(act).count()) || !(await button(act).isEnabled())) throw Error(text);
      if (expect) assert(text.includes(expect), text);
      const label = await p.locator('#source').innerText();
      assert(!label.includes('回放'), label);
      console.log(
        shot,
        label,
        (await p.locator('h1').innerText()).trim(),
        (await p.locator('.figure strong').allTextContents()).join('/'),
      );
      await p.screenshot({ path: out + '/' + shot + '.png', fullPage: true });
    }
    await p.goto(base, { waitUntil: 'domcontentloaded', timeout: 40000 });
    await ready('addReceipt', '3,000', '01');
    await click('evidence');
    assert((await p.locator('dialog').innerText()).includes('申请日'));
    await click('logs');
    assert((await p.locator('dialog').innerText()).includes('reconcile_principal'));
    await p.screenshot({ path: out + '/trace.png' });
    await click('docs');
    await p.locator('[data-id="M05"]').click();
    assert((await p.locator('dialog .original').innerText()).includes('利息 30 万元'));
    await click('close');
    await click('addReceipt');
    await ready('trySubmit', '暂不能提交', '02');
    await click('trySubmit');
    await ready('addStatement', '0 条', '03');
    await click('back');
    await click('trySubmit');
    await ready('addStatement', '0 条', '03b');
    await click('addStatement');
    await ready('sign', '可提交复核', '04');
    await click('sign');
    await ready('withdraw', '已签认', '05');
    await click('withdraw');
    await ready('july', '旧签认不适用', '06');
    await click('history');
    const history = await p.locator('dialog').innerText();
    assert(history.includes('累计创建复核任务 1 条') && history.includes('仅保留历史'), history);
    await click('close');
    await click('july');
    await ready('partial', '跨期待核', '07');
    await click('partial');
    await ready('july', '3,480', '08');
    assert((await p.locator('.figure strong').last().innerText()) === '20');
    await p.setViewportSize({ width: 390, height: 844 });
    await click('reset');
    await ready('addReceipt', '3,000', 'mobile');
    assert(await p.evaluate(() => document.documentElement.scrollWidth <= 390));
    await click('evidence');
    await click('logs');
    assert(
      await p.evaluate(
        () =>
          document.querySelector('dialog').scrollWidth <=
          document.querySelector('dialog').clientWidth + 1,
      ),
    );
    await click('close');
    await click('source');
    await click('replay');
    await p.waitForFunction(() => document.querySelector('#source').textContent.includes('回放'));
    assert.equal(runs.length, 5);
    assert.deepEqual(
      runs.map((b) => b.harness.trace.at(-1).result.calculated),
      ['3,000', '3,500', '3,500', '3,000', '3,480'],
    );
    assert(responses.every((x) => x === 200) && responses.length >= 14);
    assert.deepEqual(errors, []);
    console.log(
      'PASS',
      responses.length,
      'responses',
      runs.length,
      'comparisons',
      runs.map((r) => r.model + ' ' + r.runId.slice(0, 8)).join(', '),
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
