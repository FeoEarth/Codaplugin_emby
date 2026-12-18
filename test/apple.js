// SPDX-License-Identifier: AGPL-3.0-or-later
// Read the original app's bridge in place. Run it and the shipped plugin in
// JavaScriptCore, with a separate WebKit page for the WKWebView operations.
// Native I/O is simulated. Nothing is sent to an Emby server or CDN.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { webkit } from 'playwright-core';
import { authenticated, hash, info, loginScript, manifest, result, script, song, standard, trackInfo, user, video } from './host.js';

const root = process.env.CODA_APPLE;
if (!root) throw Error('Set CODA_APPLE to the read-only checkout of Wow-CaiCai/Coda.');
const swift = readFileSync(join(root, 'Sources/Coda/Core/Plugins/PluginHostPreload.swift'), 'utf8');
const preload = swift.match(/static let script = #"""\n([\s\S]*?)\n"""#/)[1];
const placeholder = readFileSync('docs/apple-login.txt', 'utf8');
const pageUrl = 'https://cdn.jsdelivr.net/gh/FeoEarth/Codaplugin_emby@2280c92125674bd24a6a61813d00b25fa534d9c2/docs/apple-login.txt';
const base = user.address + 'emby';
const deviceId = '5c9f7c6d-16a4-47b3-adf2-eb9246f96dfa';
const scope = JSON.stringify([base, info.Id, authenticated.User.Id]);
// Native hash() is synchronous. Compute the digests of the fixture inputs
// outside the page so no remote bridge or third-party script is needed.
const digests = Object.fromEntries([scope, ...['local:Listener', 'connect:42'].map(
  name => JSON.stringify([deviceId, base, name]))].map(k => [k, [...Buffer.from(hash(k), 'hex')]]));

function nativeBridge({ setup, digests }) {
  const NativeURL = window.URL;
  const Decoder = window.TextDecoder;
  let next = 0;
  const calls = new Map();
  window.invoke = (cap, member, args) => new Promise((resolve, reject) => {
    const id = ++next;
    calls.set(id, { resolve, reject });
    if (cap) window.__coda_invoke__(id, 'emby', cap + '@1', member, JSON.stringify(args));
    else window.__coda_activate__(id);
  });
  window.__coda_native__ = {
    setup,
    sync(name, [value, extra]) {
      switch (name) {
        case 'url.parse': {
          let u;
          try { u = extra ? new NativeURL(value, extra) : new NativeURL(value); } catch { return null; }
          const { protocol, username, password, hostname, port, pathname, search, hash } = u;
          return { protocol, username, password, hostname, port, pathname, search, hash };
        }
        case 'hash':
          if (value === 'sha256' && digests[extra]) return Uint8Array.from(digests[extra]);
          throw Error('Unexpected hash input');
        case 'hex.encode': return Array.from(value, b => b.toString(16).padStart(2, '0')).join('');
        case 'text.decode': return new Decoder(extra).decode(value);
        case 'random': return window.crypto.getRandomValues(new Uint8Array(value));
        case 'sources.register': window.registration = [value, extra]; return;
        default: throw Error('Unexpected sync ' + name);
      }
    },
    async(name, id, args) {
      window.nativeCall(name, args).then(value => {
        if (name === 'net.fetch') value.body = Uint8Array.from(value.body);
        window.__coda_settle__(id, true, value);
      }, e => window.__coda_settle__(id, false, { code: 'script', message: e.message }));
    },
    settle(id, ok, value) {
      const call = calls.get(id);
      calls.delete(id);
      if (ok) call.resolve(JSON.parse(value));
      else call.reject(Error(value.code + ' ' + value.message));
    }
  };
}

async function run(browser, platform) {
  const mobile = platform === 'ios';
  const runtime = await browser.newPage();
  const page = await browser.newPage({ isMobile: mobile, colorScheme: mobile ? 'dark' : 'light',
    viewport: mobile ? { width: 390, height: 844 } : { width: 840, height: 610 } });
  page.setDefaultTimeout(4500);
  const navigations = [];
  let mode, shown, injected, closed;
  await page.route('**/*', route => {
    navigations.push(route.request().url());
    if (route.request().url() !== pageUrl) return route.abort();
    return route.fulfill({ headers: { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' },
      body: mode === 'bad' ? 'unexpected document' : placeholder });
  });
  const requests = [];
  function net([options, body]) {
    const url = new URL(options.url);
    requests.push({ ...options, body });
    assert.equal(options.cookies, false);
    assert.equal(options.redirect, 'manual');
    const headers = new Headers(options.headers);
    if (url.hostname === 'connect.emby.media') {
      if (url.pathname.endsWith('/authenticate')) {
        assert.equal(new URLSearchParams(body).get('rawpw'), user.password);
        return { User: { Id: '42' }, AccessToken: 'cloud-token' };
      }
      assert.equal(headers.get('X-Connect-UserToken'), 'cloud-token');
      return [{ SystemId: info.Id, AccessKey: 'server-key', Name: 'Library', Url: user.address }];
    }
    assert.ok(url.href.startsWith(base + '/'));
    if (url.pathname.endsWith('/AuthenticateByName')) {
      assert.deepEqual(JSON.parse(body), { Username: user.name, Pw: user.password });
    }
    if (url.pathname.endsWith('/Connect/Exchange')) {
      assert.equal(headers.get('X-Emby-Token'), 'server-key');
      return { LocalUserId: authenticated.User.Id, AccessToken: authenticated.AccessToken };
    }
    if (url.pathname.endsWith('/Views')) return result([{ Id: 'lib', CollectionType: 'movies', Name: 'Movies' }]);
    if (url.pathname.endsWith('/Items')) return result([song, video]);
    if (url.pathname.endsWith('/5/PlaybackInfo')) {
      if (mode === 'manual') return trackInfo('mp4', 'aac');
      if (options.method === 'GET') return 404;
      assert.equal(options.method, 'POST');
      assert.equal(JSON.parse(body).AutoOpenLiveStream, false);
      return trackInfo('matroska', 'aac', { SupportsTranscoding: false, MediaStreams: [{ Type: 'Video' }] });
    }
    return standard(url);
  }

  await runtime.exposeFunction('nativeCall', async (name, args) => {
    const [arg, source, params] = args;
    switch (name) {
      case 'net.fetch': {
        const data = net(args);
        return { status: typeof data === 'number' ? data : 200, headers: { 'Content-Type': 'application/json' },
          body: [...Buffer.from(JSON.stringify(data))], url: arg.url };
      }
      case 'ui.openPage':
        assert.deepEqual(arg, { url: pageUrl });
        shown = injected = closed = false;
        await page.goto(arg.url);
        return 'login';
      case 'page.runScript':
        assert.equal(source, 'login.js');
        await page.evaluate(loginScript + '\n;true');
        injected = true;
        break;
      case 'page.show': shown = true; break;
      case 'page.close': closed = true; break;
      case 'page.evaluate': {
        const action = page.evaluate(({ source, params }) => {
          const AsyncFunction = (async () => {}).constructor;
          return new AsyncFunction(...Object.keys(params), source)(...Object.values(params));
        }, { source, params });
        if (source.includes('.next(')) {
          assert.ok(shown && injected);
          await page.waitForSelector('#fields:enabled');
          assert.equal(params.error, '');
          assert.ok(await page.isHidden('#transport'));
          assert.ok(await page.isVisible('#appleHint'));
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
          if (mode === 'dismiss') {
            await page.evaluate(() => window.dispatchEvent(new Event('coda:dismiss')));
          } else {
            if (!params.rows.length) {
              if (mode === 'connect') await page.click('#connect');
              else await page.fill('#address', user.address);
              await page.fill('#name', user.name);
              await page.fill('#password', user.password);
            } else {
              assert.equal(await page.inputValue('#password'), '');
              assert.equal(await page.innerText('#chosen'), user.address.replace(/\/$/, ''));
            }
            await page.click('#submit');
          }
        }
        return action;
      }
      default: throw Error('Unexpected async ' + name);
    }
    return null;
  });
  const setup = { pluginID: manifest.id, pluginVersion: manifest.version, hostVersion: '0.1.7',
    sources: { emby: manifest.sources[0] }, device: { platform, deviceId }, language: 'zh-Hans', locales: {} };
  await runtime.evaluate(nativeBridge, { setup, digests });
  await runtime.evaluate(preload + '\n;true');
  await runtime.evaluate(script + '\n;true');
  const call = (...args) => runtime.evaluate(args => window.invoke(...args), args);
  await call();
  const [source, registration] = await runtime.evaluate(() => window.registration);
  assert.equal(source, 'emby');
  assert.deepEqual(Object.keys(registration.capabilities).sort(), [...manifest.sources[0].requires].sort());
  mode = 'bad';
  await assert.rejects(call('auth', 'webLogin', [{}]), /page-lost/);
  assert.ok(closed && !shown && !injected);
  mode = 'dismiss';
  await assert.rejects(call('auth', 'webLogin', [{}]), /cancelled/);
  assert.equal(requests.length, 0);
  for (mode of ['manual', 'connect']) {
    const { credentials: s } = await call('auth', 'webLogin', [{}]);
    assert.ok(closed && Object.values(s).every(x => typeof x === 'string'));
    assert.equal(s.userid, 'e' + hash(scope).slice(0, 32));
    assert.ok(!JSON.stringify(s).includes(user.password));
    assert.equal(s.connectId, mode === 'manual' ? undefined : '42');
    await call('auth', 'restoreSession', [s]);
    assert.equal(await call('auth', 'validate', [s]), 'valid');
    const shelves = await call('explore', 'getShelves', []);
    assert.ok(shelves.some(x => x.id === s.userid + '.video.lib'));
    const { items } = await call('search', 'searchSongs', ['曲目 + 音频', 20, 0]);
    assert.equal(new URL(requests.at(-1).url).searchParams.get('SearchTerm'), '曲目 + 音频');
    const audio = await call('playback.audio', 'getAudioSource', [items[0], 'lossless']);
    assert.equal(new URL(audio.url).pathname, '/proxy/emby/Audio/4/stream.flac');
    assert.equal(new URL(audio.url).searchParams.get('api_key'), authenticated.AccessToken);
    const movie = await call('playback.audio', 'getAudioSource', [items[1], 'standard']);
    assert.equal(new URL(movie.url).pathname, '/proxy/emby/Videos/5/stream.' + (mode === 'manual' ? 'mp4' : 'mkv'));
    assert.equal(new URL(movie.url).searchParams.get('Static'), 'true');
    assert.equal(movie.boundedRanges, undefined);
    await call('auth', 'logout', []);
    await call('auth', 'revoke', [s]);
  }
  assert.deepEqual(navigations, Array(4).fill(pageUrl));
  await runtime.evaluate(() => window.__coda_deactivate__());
  await runtime.close();
  await page.close();
  console.log(platform, 'OK,', navigations.length, 'login flows,', requests.length, 'simulated API calls');
}

const browser = await webkit.launch();
const timeout = setTimeout(() => browser.close(), 45000);
try {
  console.log('WebKit', browser.version());
  for (const platform of ['ios', 'macos']) await run(browser, platform);
} finally {
  clearTimeout(timeout);
  await browser.close();
}
