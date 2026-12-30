// Browser-only regressions. Intercept every review. No inference requests or credentials.
// Drive a real Chromium page with Playwright and check its behavior using strict assertions.
const { chromium } = require('playwright');
// Fail the check on any mismatch in navigation, focus or review state.
const assert = require('node:assert/strict');
// Run against both the local build and the published page. Only the initial synthetic files belong here.
// Compare overview shortcuts with the file browser at the requested language and width.
async function checkOverview(p, lang, width) {
  // Keep the expected title language and a locator for the shared dialog.
  const zh = lang === 'zh-CN';
  // All source and terminology shortcuts open the same modal element.
  const dialog = p.locator('dialog');
  // Navigate the workflow by stage and change language inside the active dialog.
  const stage = (index) => p.locator('.station').nth(index).click();
  // Use the language control inside the open dialog to exercise focus restoration.
  const switchLanguage = () => dialog.locator('[data-action="language"]').click();
  // Check the page and dialog independently for horizontal overflow beyond rounding tolerance.
  const fit = async () => {
    assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    // Detect a modal that overflows even if the underlying page fits.
    assert(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth + 1));
  };
  // Close by keyboard or button, then verify focus returns to the original trigger.
  const close = async (button, escape) => {
    if (escape) await p.keyboard.press('Escape');
    else await dialog.locator('[data-action="close"]').click();
    await dialog.waitFor({ state: 'hidden' });
    // Wait for focus to return to the opener after the dialog closes.
    await p.waitForFunction((id) => document.activeElement?.id === id, button);
    assert(p.url().endsWith('#workflow'));
  };
  await p.setViewportSize({ width, height: 800 });
  await p.locator('header a[href="#workflow"]').click();
  await stage(0);
  // Limit the overview to the six documents available before any workflow actions.
  const ids = ['M01', 'M02', 'M03', 'M04', 'M05', 'M06'];
  assert.deepEqual(await p.locator('.file-shortcut code').allTextContents(), ids);
  // Capture the canonical excerpts by going through the existing file browser.
  await p.locator('#browse-files').click();
  // Keep excerpts in document order as a reference for the individual shortcuts.
  const excerpts = [];
  // Open each document through the browser's normal tab navigation.
  for (const id of ids) {
    // Select the tab by source ID so translations cannot change which file is checked.
    const tab = dialog.locator('[data-action="doc"][data-id="' + id + '"]');
    await tab.click();
    assert.equal(await tab.getAttribute('aria-current'), 'true');
    excerpts.push(await dialog.locator('.original').textContent());
  }
  assert.equal(new Set(excerpts).size, 6);
  await close('browse-files', true);
  // Use the same index to compare each shortcut with its previously captured excerpt.
  for (const [i, id] of ids.entries()) {
    // Retain the shortcut and its localized label before opening the dialog.
    const trigger = p.locator('#file-' + id);
    // Compare the shortcut label with the title of the document it opens.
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
  // Match each later workflow stage to its specific tools or decision fields.
  for (const [index, keys] of [
    [1, ['trace_drawdown', 'read_loan_document']],
    [2, ['reconcile_principal']],
    [3, ['canSubmit', 'approvalValid']],
  ]) {
    await stage(index);
    assert.deepEqual(await p.locator('.term-shortcut code').allTextContents(), keys);
    // Check every term at this stage in both languages.
    for (const key of keys) {
      // Open the term using its stable code identifier.
      const trigger = p.locator('#term-' + key);
      await trigger.click();
      // Scope the checks to the definition so unrelated page text cannot satisfy them.
      const definition = dialog.locator('.definition');
      assert.equal(await definition.locator('code').innerText(), key);
      // Save the translated title to confirm it changes while the code name stays fixed.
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

// Exercise the real page with controlled failure responses and manual playback.
(async () => {
  // Use the optional local Chrome executable or the Playwright-managed browser.
  const browser = await chromium.launch({
    headless: true,
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
  });
  try {
    // Keep one browser session through layout checks, interrupted requests and a reload.
    const p = await browser.newPage({ viewport: { width: 1280, height: 768 } });
    p.setDefaultTimeout(7000);
    // Record uncaught page errors and the provider header selected for each intercepted request.
    const errors = [],
      selected = [];
    // Keep page exceptions for the final assertion.
    p.on('pageerror', (e) => errors.push(e.message));
    // Choose the last visible action so a dialog can take precedence over the main page.
    const click = (act) =>
      p
        .locator('[data-action="' + act + '"]:visible')
        .last()
        .click();
    // Count live attempts separately from all API traffic to catch unexpected requests.
    let count = 0,
      calls = 0;
    // Signal when the first request starts and keep it pending until the UI cancels it.
    const pending = Promise.withResolvers(),
      release = Promise.withResolvers();
    // Intercept API traffic before navigation to simulate a stall, a 429 and a truncated run.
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
    // Repeat the navigation and sizing checks with both sets of interface labels.
    for (const lang of ['zh-CN', 'en']) {
      assert.equal(await p.locator('html').getAttribute('lang'), lang);
      // Test the overview dialogs at desktop and phone widths.
      for (const width of [1360, 390]) await checkOverview(p, lang, width);
      // Visit both pages without initiating a comparison.
      for (const route of ['home', 'demo']) {
        await p.locator('nav a[href="#' + route + '"]').click();
        await p.waitForSelector(route === 'demo' ? '.timeline' : '.hero');
        // Check for horizontal overflow at fifteen widths on each page and in each language.
        for (const width of [
          320, 360, 375, 390, 420, 590, 640, 700, 768, 830, 841, 950, 1024, 1220, 1360,
        ]) {
          await p.setViewportSize({ width, height: 780 });
          assert(
            // Compare the rendered document width to the current viewport at each breakpoint.
            await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
            lang + ' / ' + route + ' / ' + width,
          );
        }
      }
      await click('language');
    }
    assert.equal(calls, 0);
    // Use the presence of the hosted model picker to choose the expected cancellation flow.
    const remote = !!(await p.locator('#model-choice').count());
    if (remote) assert.equal(await p.locator('#model-choice').inputValue(), 'gemini');
    await click('start');
    await pending.promise;
    assert.equal(await p.locator('#model-choice').count(), 0);
    // Wait until the elapsed timer advances before changing language during the pending request.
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
    // The second request should show a rate-limit message and stop the timer.
    await p.waitForSelector('.error');
    assert.match(await p.locator('.error').innerText(), /minute/);
    assert.equal(await p.locator('#elapsed').count(), 0);
    if (remote) {
      assert.equal(await p.locator('#model-choice').inputValue(), 'glm');
      await p.locator('#model-choice').selectOption('gemini');
    }
    // The third response has HTTP success but lacks a verified final event.
    await click('retry');
    await p.waitForSelector('.error');
    assert.match(await p.locator('.error').innerText(), /verified/);
    assert.equal(await p.locator('.judgment,[data-action="addReceipt"],blockquote').count(), 0);
    // Only explicit playback should restore the decision without another live request.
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
  // Report browser failures to the shell with a nonzero exit status.
  console.error(e);
  process.exitCode = 1;
});
