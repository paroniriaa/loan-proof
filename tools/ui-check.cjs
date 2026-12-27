// Browser-only regressions. Intercept every review. No inference requests or credentials.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
(async () => {
  const browser = await chromium.launch({
    headless: true,
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
  });
  try {
    const p = await browser.newPage({ viewport: { width: 1280, height: 768 } });
    p.setDefaultTimeout(7000);
    const errors = [];
    p.on('pageerror', (e) => errors.push(e.message));
    const click = (act) =>
      p
        .locator('[data-action="' + act + '"]:visible')
        .last()
        .click();
    let count = 0,
      calls = 0;
    const pending = Promise.withResolvers(),
      release = Promise.withResolvers();
    await p.route('**/api/**', async (route) => {
      calls++;
      if (!route.request().url().endsWith('/live')) return route.abort();
      switch (++count) {
        case 1:
          pending.resolve();
          await release.promise;
          return route.abort();
        case 2:
          return route.fulfill({ status: 429, body: '{}' });
        default:
          return route.fulfill({
            status: 200,
            contentType: 'application/x-ndjson',
            body:
              JSON.stringify({
                type: 'start',
                ms: 0,
                runId: 'interrupted',
                model: 'fixture',
                provider: 'fixture',
              }) + '\n',
          });
      }
    });
    await p.goto(process.argv[2] || 'http://127.0.0.1:8787/', {
      waitUntil: 'networkidle',
      timeout: 30000,
    });
    for (const lang of ['zh-CN', 'en']) {
      assert.equal(await p.locator('html').getAttribute('lang'), lang);
      for (const route of ['home', 'demo']) {
        await p.locator('nav a[href="#' + route + '"]').click();
        await p.waitForSelector(route === 'demo' ? '.timeline' : '.hero');
        for (const width of [
          320, 360, 375, 390, 420, 590, 640, 700, 768, 830, 841, 950, 1024, 1220, 1360,
        ]) {
          await p.setViewportSize({ width, height: 780 });
          assert(
            await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
            lang + ' / ' + route + ' / ' + width,
          );
        }
      }
      await click('language');
    }
    assert.equal(calls, 0);
    await click('start');
    await pending.promise;
    await click('language');
    assert.equal(count, 1);
    await click('reset');
    release.resolve();
    await p.waitForSelector('[data-action="start"]');
    assert.equal(await p.locator('.error,.judgment,blockquote').count(), 0);
    await click('start');
    await p.waitForSelector('.error');
    assert.match(await p.locator('.error').innerText(), /minute/);
    await click('retry');
    await p.waitForSelector('.error');
    assert.match(await p.locator('.error').innerText(), /verified/);
    assert.equal(await p.locator('.judgment,[data-action="addReceipt"],blockquote').count(), 0);
    await click('replay');
    await p.waitForSelector('.judgment');
    assert.match(await p.locator('#source').innerText(), /Recording/);
    assert.equal(count, 3);
    await click('reset');
    await p.reload();
    await p.waitForSelector('[data-action="start"]');
    assert.equal(await p.locator('html').getAttribute('lang'), 'en');
    assert.equal(calls, 3);
    assert.deepEqual(errors, []);
    console.log(
      'PASS 60 layout checks, no automatic inference, cancellation, 429, truncated stream, explicit playback, reset and language persistence.',
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
