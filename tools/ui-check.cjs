// Browser-only regressions. Intercept every review. No inference requests or credentials.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
// Run against both the local build and the published page. Only the initial synthetic files belong here.
async function checkOverview(p, lang, width) {
  const zh = lang === 'zh-CN';
  const dialog = p.locator('dialog');
  const stage = (index) => p.locator('.station').nth(index).click();
  const switchLanguage = () => dialog.locator('[data-action="language"]').click();
  const fit = async () => {
    assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    assert(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth + 1));
  };
  const close = async (button, escape) => {
    if (escape) await p.keyboard.press('Escape');
    else await dialog.locator('[data-action="close"]').click();
    await dialog.waitFor({ state: 'hidden' });
    await p.waitForFunction((id) => document.activeElement?.id === id, button);
    assert(p.url().endsWith('#workflow'));
  };
  await p.setViewportSize({ width, height: 800 });
  await p.locator('header a[href="#workflow"]').click();
  await stage(0);
  const ids = ['M01', 'M02', 'M03', 'M04', 'M05', 'M06'];
  assert.deepEqual(await p.locator('.file-shortcut code').allTextContents(), ids);
  // Capture the canonical excerpts by going through the existing file browser.
  await p.locator('#browse-files').click();
  const excerpts = [];
  for (const id of ids) {
    const tab = dialog.locator('[data-action="doc"][data-id="' + id + '"]');
    await tab.click();
    assert.equal(await tab.getAttribute('aria-current'), 'true');
    excerpts.push(await dialog.locator('.original').textContent());
  }
  assert.equal(new Set(excerpts).size, 6);
  await close('browse-files', true);
  for (const [i, id] of ids.entries()) {
    const trigger = p.locator('#file-' + id);
    const label = await trigger.locator('span').innerText();
    if (i === 0) {
      await trigger.focus();
      await p.keyboard.press('Enter');
    } else await trigger.click();
    assert.equal(await dialog.locator('.tabs .active').getAttribute('data-id'), id);
    assert.equal(await dialog.locator('h3').innerText(), label);
    assert.equal(await dialog.locator('.original').textContent(), excerpts[i]);
    assert.equal(await dialog.locator('.evidence-tabs').isVisible(), false);
    await fit();
    if (i === 2) {
      await switchLanguage();
      assert.notEqual(await dialog.locator('h3').innerText(), label);
      assert.equal(await dialog.locator('.original').textContent(), excerpts[i]);
      await switchLanguage();
    }
    await close('file-' + id, i % 2 === 0);
  }
  for (const [index, keys] of [
    [1, ['trace_drawdown', 'read_loan_document']],
    [2, ['reconcile_principal']],
    [3, ['canSubmit', 'approvalValid']],
  ]) {
    await stage(index);
    assert.deepEqual(await p.locator('.term-shortcut code').allTextContents(), keys);
    for (const key of keys) {
      const trigger = p.locator('#term-' + key);
      await trigger.click();
      const definition = dialog.locator('.definition');
      assert.equal(await definition.locator('code').innerText(), key);
      const title = await definition.locator('h3').innerText();
      assert.equal(/[\u4e00-\u9fff]/.test(title), zh);
      assert((await definition.locator('.example').innerText()).length > 25);
      await fit();
      await switchLanguage();
      assert.notEqual(await definition.locator('h3').innerText(), title);
      assert.equal(await definition.locator('code').innerText(), key);
      await switchLanguage();
      await close('term-' + key, true);
    }
  }
  await p.locator('header a[href="#stack"]').click();
  await p.waitForURL('**#stack');
  assert.equal(await p.locator('#stack dl dt').count(), 4);
  assert.equal(await p.locator('#stack a, #stack button').count(), 0);
  assert.doesNotMatch(
    await p.locator('#stack').innerText(),
    /JavaScript|GitHub Pages|Cloudflare|NDJSON|Node\.js|Gemini|GLM-|Qwen/i,
  );
  assert(await p.locator('header a[href="https://github.com/paroniriaa/loan-proof"]').isVisible());
  console.log(
    'PASS overview',
    lang,
    width,
    '6 sources, 5 explanations, focus, localization and non-linked capabilities',
  );
}

(async () => {
  const browser = await chromium.launch({
    headless: true,
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
  });
  try {
    const p = await browser.newPage({ viewport: { width: 1280, height: 768 } });
    p.setDefaultTimeout(7000);
    const errors = [],
      selected = [];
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
      selected.push(route.request().headers()['x-loan-model']);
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
                provider: 'Gemini',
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
      for (const width of [1360, 390]) await checkOverview(p, lang, width);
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
    const remote = !!(await p.locator('#model-choice').count());
    if (remote) assert.equal(await p.locator('#model-choice').inputValue(), 'gemini');
    await click('start');
    await pending.promise;
    assert.equal(await p.locator('#model-choice').count(), 0);
    await p.waitForFunction(() => parseInt(document.getElementById('elapsed').textContent) >= 1);
    await click('language');
    assert.equal(count, 1);
    if (remote) {
      assert.equal(await p.locator('#switch-model').isVisible(), false);
      await p.waitForSelector('#switch-model:visible', { timeout: 12000 });
      assert.match(await p.locator('#switch-model').innerText(), /GLM/);
      await click('switchModel');
      release.resolve();
    } else {
      await click('reset');
      release.resolve();
      assert.equal(await p.locator('#elapsed').count(), 0);
      await p.waitForSelector('[data-action="start"]');
      assert.equal(await p.locator('.error,.judgment,blockquote').count(), 0);
      await click('start');
    }
    await p.waitForSelector('.error');
    assert.match(await p.locator('.error').innerText(), /minute/);
    assert.equal(await p.locator('#elapsed').count(), 0);
    if (remote) {
      assert.equal(await p.locator('#model-choice').inputValue(), 'glm');
      await p.locator('#model-choice').selectOption('gemini');
    }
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
    assert.deepEqual(selected, remote ? ['gemini', 'glm', 'gemini'] : Array(3).fill(undefined));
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
