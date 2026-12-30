// Exercise a running server with real model requests in a clean browser context.
// Drive Chromium with Playwright, enforce strict assertions and prepare screenshot folders.
const { chromium } = require('playwright');
// Require strict equality for the recorded and displayed case values.
const assert = require('node:assert/strict');
// Create a dedicated directory for each set of browser screenshots.
const { mkdirSync } = require('node:fs');
// Use the supplied site or local server and optionally select GLM on the hosted page.
const base = process.argv[2] || 'http://127.0.0.1:8787/';
// Select the optional GLM run independently of the target URL.
const useGlm = process.argv[3] === 'glm';
// Separate screenshots by host and model selection under the artifacts directory.
const out = 'artifacts/' + new URL(base).hostname.split('.')[0] + (useGlm ? '-glm' : '');
mkdirSync(out, { recursive: true });
// Walk the live demo end to end. Each fresh comparison uses real model quota.
(async () => {
  // Use the installed browser at CHROME_PATH when provided, otherwise use Playwright's Chromium.
  const browser = await chromium.launch({
    headless: true,
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
  });
  try {
    // Start in a desktop-sized Chinese browser context before switching layouts and languages.
    const p = await browser.newPage({ viewport: { width: 1360, height: 765 }, locale: 'zh-CN' });
    p.setDefaultTimeout(15000);
    // Collect errors, HTTP statuses, verified comparisons and pending response reads separately.
    const errors = [],
      responses = [],
      runs = [],
      bodies = [];
    // Save uncaught page errors so the next checkpoint can fail with their messages.
    p.on('pageerror', (err) => errors.push(err.message));
    // Count API responses except preflights and inspect every live comparison in detail.
    p.on('response', (res) => {
      if (!res.url().includes('/api/') || res.request().method() === 'OPTIONS') return;
      responses.push(res.status());
      if (!res.url().endsWith('/live')) return;
      bodies.push(
        res
          .text()
          // Check the completed response body before recording a successful comparison.
          .then((body) => {
            assert.equal(res.status(), 200, body.slice(0, 150));
            assert.match(res.headers()['content-type'], /ndjson/);
            assert.match(res.headers()['cache-control'], /no-store/);
            // Decode one event per NDJSON line after the full response has arrived.
            const events = body
              .trim()
              .split('\n')
              // Decode each complete NDJSON frame before checking the run.
              .map((line) => JSON.parse(line));
            // Keep the final event's run for validation once the stream is confirmed complete.
            const run = events.at(-1).run;
            // Include the event sequence and timings when a live comparison ends in error.
            if (events.at(-1).type === 'error')
              console.log(
                'Incomplete stream',
                events[0].runId,
                // Include server times in failure diagnostics to locate the stalled phase.
                events.map((e) => e.type + '@' + e.ms),
                events.at(-1).code,
              );
            assert.equal(events.at(-1).type, 'done');
            assert.equal(events[0].runId, run.runId);
            // Confirm the initial dispatch order before either model reply is processed.
            assert.deepEqual(
              events.slice(1, 3).map((e) => [e.type, e.side, e.phase]),
              [
                ['request', 'direct', 'answer'],
                ['request', 'harness', 'select'],
              ],
            );
            // Count the lookup and calculation results, the single decision and the two answers.
            assert(events.filter((e) => e.type === 'tool-result').length >= 2);
            assert.equal(events.filter((e) => e.type === 'gate').length, 1);
            // Both branches must have returned an answer.
            assert.equal(events.filter((e) => e.type === 'answer').length, 2);
            // Reject reused run IDs even when a retry uses exactly the same input.
            assert(!runs.some((r) => r.runId === run.runId));
            assert.equal(run.model, runs[0]?.model || run.model);
            // Check for a successful model lookup and an independent system calculation.
            assert(run.harness.trace.some((t) => t.ok && t.source === 'model'));
            assert(run.harness.trace.some((t) => t.ok && t.source === 'policy'));
            runs.push(run);
            // Log each event's elapsed time next to the run and input identifiers.
            console.log(
              'live',
              run.model,
              run.runId.slice(0, 8),
              run.inputHash.slice(0, 8),
              // Preserve event order and server timing for inspection after the browser closes.
              events.map((e) => e.type + '@' + e.ms).join(' '),
            );
          })
          // Keep asynchronous response failures visible to the main test loop.
          .catch((e) => {
            errors.push(e.message);
            console.log('stream error', e.message);
          }),
      );
    });
    // Target the last visible control for an action so open dialogs take precedence.
    const button = (act) => p.locator('[data-action="' + act + '"]:visible').last();
    // Click by action ID so the same steps work in both languages.
    const click = (act) => button(act).click();
    // Check layout before saving each full-page screenshot.
    const shot = async (name) => {
      // Measure how far the document extends beyond the visible viewport.
      const width = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert(width <= 1, name + ' overflow ' + width);
      // Allow the same one-pixel rounding margin inside an open dialog.
      if (await p.locator('dialog[open]').count())
        assert(await p.locator('dialog').evaluate((d) => d.scrollWidth <= d.clientWidth + 1), name);
      await p.screenshot({ path: out + '/' + name + '.png', fullPage: true });
    };
    // Wait for the next enabled action or report the full page text on failure.
    const wait = async (act) => {
      await p.waitForSelector('main [data-action="' + act + '"]:enabled, main .error', {
        timeout: 99000,
      });
      if (await p.locator('.error').count()) {
        await Promise.all(bodies);
        throw Error(await p.locator('main').innerText());
      }
    };
    // Compare the visible state and original replies with the completed network response.
    const ready = async (act, expected, name) => {
      await wait(act);
      await Promise.all(bodies);
      assert.deepEqual(errors, []);
      // Read the workflow text only after all outstanding response checks have finished.
      const text = await p.locator('main').innerText();
      if (expected) assert(text.includes(expected), text);
      assert(!/缓存|回放|Recording|cache/i.test(await p.locator('#source').innerText()));
      if (!(await p.locator('.stop').count())) {
        assert.equal(
          await p.locator('.timeline li.finished').count(),
          runs.at(-1).harness.trace.length + 2,
        );
        // Expect a positive final timeline item only after full documentation or signing.
        const pass = ['04', '05'].includes(name);
        // The final timeline item carries the explanation's review status.
        const explaining = p.locator('.timeline li:last-child');
        assert(
          await explaining.evaluate(
            // Read the status class applied to the explanation row.
            (li, expected) => li.classList.contains(expected),
            pass ? 'passed' : 'attention',
          ),
        );
        // Check the icon's rendered color and accessible name against the same rule outcome.
        const icon = explaining.locator('i[role="img"]');
        assert.equal(
          // Inspect the final CSS color after all responsive overrides have applied.
          await icon.evaluate((i) => getComputedStyle(i).backgroundColor),
          pass ? 'rgb(228, 244, 238)' : 'rgb(255, 218, 89)',
        );
        assert.match(
          await icon.getAttribute('aria-label'),
          pass ? /可提交复核|已签认/ : /不可提交|Submission blocked/,
        );
        assert.equal(await p.locator('.direct blockquote').innerText(), runs.at(-1).direct.answer);
        assert.equal(
          await p.locator('.timeline li:last-child span').innerText(),
          runs.at(-1).harness.answer,
        );
      }
      console.log(name, await p.locator('.figure strong').allTextContents());
      await shot(name);
    };
    await p.goto(base, { waitUntil: 'networkidle', timeout: 40000 });
    await p.waitForSelector('.hero');
    await shot('home');
    // Visit each overview stage and open the sample documents where available.
    for (const i of [0, 1, 2, 3]) {
      await p.locator('[data-index="' + i + '"]').click();
      if (i === 3) continue;
      await click('sample');
      assert(await p.locator('dialog .original').count());
      assert.equal(await p.locator('dialog [data-action="evidence"]').count(), 0);
      await click('close');
    }
    await click('language');
    assert.equal(await p.locator('html').getAttribute('lang'), 'en');
    assert((await p.locator('#stack').innerText()).includes('Tech stack'));
    await p.setViewportSize({ width: 390, height: 844 });
    await shot('home-en');
    await click('language');
    await shot('home-cn');
    await p.setViewportSize({ width: 1360, height: 765 });
    await p.locator('.cta a.primary').click();
    await wait('start');
    assert.equal(await p.locator('.figure,blockquote,.timeline .finished').count(), 0);
    await click('docs');
    await p.locator('[data-id="M05"]').click();
    assert((await p.locator('dialog .original').innerText()).includes('利息 30 万元'));
    await click('close');
    await click('logs');
    assert(!/3,000|R-629/.test(await p.locator('dialog').innerText()));
    await click('close');
    assert.deepEqual(responses, []);
    // The model picker distinguishes the hosted demo from a local provider.
    const cloud = !!(await p.locator('#model-choice').count());
    if (cloud) {
      assert.equal(await p.locator('#model-choice').inputValue(), 'gemini');
      if (useGlm) await p.locator('#model-choice').selectOption('glm');
    }
    await shot('ready');
    await click('start');
    await p.waitForSelector('.timeline .running, .timeline .finished, .error');
    await shot('running');
    await p.waitForSelector('.timeline .finished, .error', { timeout: 90000 });
    await shot('progress');
    await ready('addReceipt', '3,000', '01');
    if (cloud) assert.equal(runs[0].provider, useGlm ? 'Workers AI' : 'Gemini');
    await click('evidence');
    assert((await p.locator('dialog').innerText()).includes('申请日'));
    await click('logs');
    // Check the log for this run's ID and the mandatory reconciliation entry.
    const log = await p.locator('dialog').innerText();
    assert(
      log.includes('reconcile_principal') &&
        log.includes(runs[0].runId) &&
        log.includes('本轮事件'),
    );
    await shot('trace');
    await click('language');
    assert((await p.locator('dialog').innerText()).includes('Run timeline'));
    await click('language');
    await click('close');
    await click('retry');
    await ready('addReceipt', '500', '01b');
    assert.equal(runs.length, 2);
    assert.equal(runs[0].inputHash, runs[1].inputHash);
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
    if (cloud && !useGlm) {
      // Four comparisons = twelve Gemini requests. Respect free-tier RPM.
      console.log('Waiting for the next free-tier window');
      // Pause for 62 seconds before starting the next hosted Gemini comparison.
      await new Promise((resolve) => setTimeout(resolve, 62000));
    }
    await click('withdraw');
    await ready('july', '旧签认不适用', '06');
    await click('history');
    // Check that withdrawal preserves one previous review and marks the old approval historical.
    const history = await p.locator('dialog').innerText();
    assert(history.includes('累计创建复核任务 1 条') && history.includes('仅保留历史'), history);
    await click('close');
    await click('july');
    await ready('partial', '跨期待核', '07');
    await click('partial');
    await ready('july', '3,480', '08');
    assert.equal(await p.locator('.figure strong').last().innerText(), '20');
    await p.setViewportSize({ width: 390, height: 844 });
    await click('reset');
    await wait('start');
    await click('language');
    await shot('ready-en-mobile');
    await click('start');
    await ready('addReceipt', 'Submission blocked', 'mobile');
    // Retain the English replies to verify that changing the interface preserves the original text.
    const english = runs.at(-1);
    console.log('English answers', english.direct.answer, english.harness.answer);
    assert.match(english.direct.answer, /[a-z]{4}/i);
    assert.match(english.harness.answer, /[a-z]{4}/i);
    await click('evidence');
    await shot('mobile-evidence');
    await click('logs');
    await shot('mobile-trace');
    await click('close');
    await click('language');
    assert.equal(await p.locator('.direct blockquote').innerText(), english.direct.answer);
    await click('source');
    await click('replay');
    // Wait for both the replay label and the decision to appear after manual playback.
    await p.waitForFunction(
      () =>
        document.querySelector('#source').textContent.includes('回放') &&
        document.querySelector('.judgment'),
    );
    assert.equal(await p.locator('.timeline li.finished.attention:last-child').count(), 1);
    await click('reset');
    await wait('start');
    assert.equal(await p.locator('.judgment').count(), 0);
    await p.locator('.brand').click();
    await p.waitForSelector('.hero');
    assert.equal(runs.length, 8);
    // Sort the eight server durations numerically to compute their median and range.
    const times = runs.map((r) => r.elapsed).sort((a, b) => a - b);
    console.log('Server ms: min', times[0], 'median', (times[3] + times[4]) / 2, 'max', times[7]);
    // Compare the last tool's principal across the eight runs in workflow order.
    assert.deepEqual(
      runs.map((r) => r.harness.trace.at(-1).result.calculated),
      ['3,000', '3,000', '3,500', '3,500', '3,500', '3,000', '3,480', '3,000'],
    );
    assert.deepEqual(responses, Array(11).fill(200));
    assert.deepEqual(errors, []);
    // The generation count assumes three provider turns per successful comparison.
    console.log(
      'PASS',
      responses.length,
      'backend responses,',
      runs.length,
      'unique live comparisons,',
      runs.length * 3,
      'generation calls.',
    );
  } finally {
    await browser.close();
  }
})().catch((err) => {
  // Report browser or model failures to the shell after cleanup.
  console.error(err);
  process.exitCode = 1;
});
