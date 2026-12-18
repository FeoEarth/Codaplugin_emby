import { chromium } from 'playwright-core';
import { strict as assert } from 'node:assert';
import { loginScript } from './host.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || '/usr/bin/chromium' });
try {
  for (const [width, height, theme] of [[320, 640, 'light'], [390, 844, 'dark'], [850, 550, 'light']]) {
    const page = await browser.newPage({ viewport: { width, height }, colorScheme: theme });
    const network = [];
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('request', req => network.push(req.url()));
    await page.route('**/*', route => route.abort());
    await page.setContent('<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; base-uri \'none\'; form-action \'none\'; script-src \'unsafe-inline\' \'unsafe-eval\' https:; style-src \'unsafe-inline\' https:"><body></body>');
    if (process.env.CODA_ANDROID) {
      const asset = readFileSync(join(process.env.CODA_ANDROID, 'app/src/main/assets/coda-page.js'), 'utf8');
      await page.evaluate(() => {
        window.answers = {};
        window.codaAndroid = { postMessage(payload) {
          const msg = JSON.parse(payload);
          if (msg.type === 'ok') window.answers[msg.id] = msg.data;
        } };
      });
      await page.addScriptTag({ content: asset });
      await page.evaluate(code => window.codaEvaluate('init', code, {}, true), loginScript);
    } else await page.addScriptTag({ content: loginScript });
    const next = async (rows = [], error = '') => {
      await page.evaluate(({ rows, error }) => {
        window.action = window.codaEvaluate ?
          window.codaEvaluate('submit', 'return window.embyLogin.next(rows, error, android, apple)', { rows, error, android: true, apple: false }, false)
            .then(() => window.answers.submit) : window.embyLogin.next(rows, error, true);
      }, { rows, error });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    };
    const action = () => page.evaluate(() => window.action);
    await next();
    if (process.env.SCREENSHOTS) await page.screenshot({ path: join(process.env.SCREENSHOTS, width + '.png'), fullPage: true });
    assert.equal(await page.inputValue('#read'), 'auto');
    await page.fill('#address', 'https://nas.test');
    await page.selectOption('#read', 'continuous');
    await page.check('#audio');
    assert.equal(await page.isVisible('#transport'), false);
    await page.uncheck('#audio');
    assert.equal(await page.isVisible('#transport'), true);
    await page.fill('#name', 'Local');
    await page.click('#submit');
    assert.equal((await action()).videoRead, 'continuous');
    await next();
    await page.fill('#address', 'https://tv.example.com');
    await page.click('#nodeBox summary');
    await page.fill('#node', 'edge.example.com');
    await page.fill('#name', 'Local');
    await page.click('#submit');
    assert.equal((await action()).videoNode, 'edge.example.com');
    await next();
    await page.fill('#address', 'http://nas.test:8096/media');
    assert.equal(await page.inputValue('#node'), '');
    assert.equal(await page.isVisible('#transport'), false);
    await page.fill('#name', 'Local');
    await page.fill('#password', ' local password ');
    assert.ok(await page.isVisible('#http'));
    await page.check('#audio');
    await page.click('#submit');
    assert.ok(await page.isEnabled('#submit'));
    await page.check('#allow');
    await page.click('#submit');
    const manual = await action();
    assert.equal(manual.password, ' local password ');
    assert.equal(manual.videoRead, 'auto');
    assert.equal(manual.videoNode, '');
    assert.ok(manual.allowHttp && manual.audioOnly && manual.mode === 'manual');
    assert.equal(await page.inputValue('#password'), '');
    for (const button of ['original', 'keep']) {
      await page.evaluate(() => {
        window.action = window.codaEvaluate
          ? window.codaEvaluate('video', 'return window.embyLogin.videoChoice()', {}, false)
            .then(() => window.answers.video) : window.embyLogin.videoChoice();
      });
      assert.ok(await page.isVisible('#policy'));
      assert.equal(await page.isVisible('form'), false);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.click('#' + button);
      assert.equal(await action(), button === 'original' ? 'auto' : 'audio');
    }
    await next([], '测试重试');
    assert.equal(await page.isVisible('#policy'), false);
    assert.equal(await page.innerText('#error'), '测试重试');
    await page.fill('#password', 'server-only');
    await page.uncheck('#audio');
    await page.click('#connect');
    assert.equal(await page.inputValue('#password'), '');
    assert.equal(await page.isVisible('#local'), false);
    await page.fill('#name', 'user@example.com');
    await page.fill('#password', 'connect-only');
    await page.click('#submit');
    assert.equal((await action()).mode, 'connect');
    const choices = [{ name: '<img src=x>', address: 'https://cloud.test/proxy' },
      { name: 'Home', address: 'http://192.168.1.8:8096' }];
    await next(choices);
    assert.equal(await page.locator('img').count(), 0);
    assert.equal(await page.isVisible('#transport'), true);
    await page.selectOption('#read', 'ranges');
    await page.click('#submit');
    assert.equal((await action()).videoRead, 'ranges');
    await next(choices);
    await page.click('#nodeBox summary');
    await page.fill('#node', '*.example.com');
    await page.selectOption('#server', { index: 1 });
    assert.equal(await page.inputValue('#node'), '');
    assert.equal(await page.isVisible('#transport'), false);
    assert.ok(await page.isVisible('#http'));
    await page.check('#allow');
    await page.click('#submit');
    const selected = await action();
    assert.equal(selected.index, 1);
    assert.equal(selected.mode, 'choose');
    assert.equal(selected.password, '');
    await next(choices, '重新选择');
    await page.click('#back');
    assert.equal((await action()).mode, 'back');
    await next();
    await page.evaluate(() => window.dispatchEvent(new Event('coda:dismiss')));
    assert.equal(await action(), null);
    assert.deepEqual(network, []);
    assert.deepEqual(errors, []);
    await page.close();
    console.log(width, height, theme, 'OK');
  }
} finally {
  await browser.close();
}
