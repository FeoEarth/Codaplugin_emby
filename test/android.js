// Optional Linux integration test. Only reads the specified host checkout.
// The stock QuickJS engine and coda-host.js run the exact packaged entry.
// Node substitutes for JNI/Binder, native codec services, WebView and HTTP.
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { randomBytes } from 'node:crypto';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { manifest, script, user, standard, song, video, result, trackInfo } from './host.js';
import { serverAddress } from '../src/api.js';
import { seek } from './seek.js';

const windows = process.argv.includes('--windows');
const platform = windows ? 'windows' : 'android';
const root = resolve(windows ? process.env.CODA_WINDOWS || '../Coda_Windows' : process.env.CODA_ANDROID || '../Coda_Android');
const q = join(root, windows ? 'native/plugins/native/quickjs' : 'third_party/quickjs-wrapper/native/quickjs');
const prelude = readFileSync(join(root, windows ? 'src/main/resources/plugins/coda-host.js' : 'app/src/main/assets/coda-host.js'), 'utf8');
const temp = mkdtempSync('node_modules/quickjs-');
const binary = join(temp, 'runner');
const live = process.env.EMBY_TEST_URL;
const login = live ? { mode: 'manual', address: live, allowHttp: true,
  name: process.env.EMBY_TEST_USER, password: process.env.EMBY_TEST_PASSWORD || '' } :
  { ...user, address: 'https://tv.example.test:8920/proxy/' };
if (live) {
  assert.ok(login.name && serverAddress(live));
  assert.ok(/^https?:\/\/127\.0\.0\.1:\d+\//.test(live), 'Use a disposable loopback fixture');
}

let child;
try {
  const version = readFileSync(join(q, 'VERSION'), 'utf8').trim();
  execFileSync('gcc', ['-std=gnu11', '-O1', '-fno-strict-aliasing', '-DCONFIG_VERSION="' + version + '"',
    '-I', q, 'test/quickjs.c', ...['quickjs', 'cutils', 'dtoa', 'libregexp', 'libunicode'].map(x => join(q, x + '.c')),
    '-lm', '-pthread', '-o', binary]);
  child = spawn(binary, [], { env: {}, stdio: ['pipe', 'pipe', 'inherit'] });
  const stdout = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let completed, registration, signedIn = false, invocation = 0, lookups = 0, probes = 0;
  const replies = [];
  const send = line => child.stdin.write(line + '\n');
  const bytes = x => typeof x === 'string' ? Buffer.from(x) : Buffer.from(x.base64, 'base64');

  async function handle(method, args) {
    if (method === 'ui.page') {
      const [op, , arg, values] = args;
      if (op === 'open') return 'test-page';
      if (op === 'script') assert.equal(arg, 'login.js');
      if (op === 'evaluate') {
        if (arg.includes('dismissed')) return false;
        assert.equal(values.error, '');
        assert.equal(signedIn, false);
        signedIn = true;
        return login;
      }
      return null;
    }
    assert.equal(method, 'net.fetch');
    const [opts, body] = args;
    const url = new URL(opts.url);
    assert.equal(url.origin, new URL(login.address).origin);
    assert.equal(opts.cookies, false);
    assert.equal(opts.redirect, 'manual');
    if (live) {
      const r = await fetch(url, {
        method: opts.method, headers: opts.headers, redirect: opts.redirect,
        body: body ? Buffer.from(body, 'base64') : undefined, signal: AbortSignal.timeout(opts.timeout)
      });
      return { status: r.status, headers: Object.fromEntries(r.headers),
        body: Buffer.from(await r.arrayBuffer()).toString('base64') };
    }
    if (opts.headers.Range) {
      assert.equal(url.pathname, '/proxy/emby/play/video/opaque-60');
      assert.equal(opts.method, 'GET');
      assert.equal(opts.userAgent, 'Coda Android');
      assert.deepEqual(opts.headers, { Range: 'bytes=0-0' });
      probes++;
      return { status: 302, headers: { location: url.href.replace('tv.example.test', 'edge.example.test') }, body: '' };
    }
    const data = demo(url, opts, body);
    return { status: typeof data === 'number' ? data : 200, headers: {},
      body: Buffer.from(JSON.stringify(data)).toString('base64') };
  }

  function demo(url, opts, body) {
    if (url.pathname.endsWith('/PlaybackInfo')) lookups++;
    if (url.pathname.endsWith('/Items/51/PlaybackInfo')) {
      if (opts.method === 'GET') return 405;
      assert.equal(opts.method, 'POST');
      const request = JSON.parse(Buffer.from(body, 'base64').toString());
      assert.equal(request.UserId, '001');
      assert.equal(request.AutoOpenLiveStream, false);
      return { MediaSources: [{ Id: 'edition.51', ItemId: '51', SupportsDirectStream: true,
        SupportsTranscoding: false, MediaStreams: [{ Type: 'Video' }] }] };
    }
    if (url.pathname.endsWith('/Users/001/Items/51')) return { Id: '51', RunTimeTicks: 990000000 };
    if (url.pathname.endsWith('/Items/60/PlaybackInfo')) return trackInfo('mkv', 'aac', {
      ItemId: '60', Size: 154500000, SupportsDirectStream: true, SupportsTranscoding: false,
      DirectStreamUrl: '/play/video/opaque-60?api_key=sample%2Btoken%3D'
    });
    if (url.pathname.endsWith('/Views'))
      return result([{ Id: '8', CollectionType: 'tvshows', Name: 'Test' }]);
    if (url.searchParams.get('ParentId') === '8') {
      const start = Number(url.searchParams.get('StartIndex'));
      const size = Math.min(Number(url.searchParams.get('Limit')), 51 - start);
      const Items = Array.from({ length: size }, (_, i) => ({ ...video, Id: String(10 + start + i) }));
      return { Items, TotalRecordCount: 51 };
    }
    if (url.pathname.endsWith('/Items')) return result([song, video]);
    if (!url.pathname.endsWith('/Items/5/PlaybackInfo')) return standard(url);
    return trackInfo('mkv', 'eac3', {
      ItemId: '5', SupportsTranscoding: false, DefaultAudioStreamIndex: 2,
      MediaStreams: [{ Type: 'Audio', Codec: 'aac', Index: 1 }, { Type: 'Audio', Codec: 'eac3', Index: 2 }],
      DirectStreamUrl: '/videos/5/original.mkv?DeviceId=' + signed.credentials.deviceId +
        '&MediaSourceId=mediasource_4&PlaySessionId=play123&api_key=sample%2Btoken%3D'
    });
  }

  async function bridge([method, raw, id]) {
    const args = JSON.parse(raw);
    if (id) {
      replies.push([id, true, await handle(method, args[1])]);
      return {};
    }
    switch (method) {
      case 'settle': completed = args; return {};
      case 'sources.register': registration = args[1]; return {};
      case 'url.parse': {
        const u = new URL(args[0]);
        return { value: Object.fromEntries(['protocol', 'hostname', 'port', 'username', 'password',
          'pathname', 'search', 'hash'].map(k => [k, u[k]])) };
      }
      case 'random': return { bytes: randomBytes(args[0]).toString('base64') };
      case 'hash': return { bytes: (await import('node:crypto')).createHash(args[0]).update(bytes(args[1])).digest('base64') };
      case 'hex.encode': return { value: bytes(args[0]).toString('hex') };
      case 'base64.encode': return { value: bytes(args[0]).toString('base64') };
      case 'text.decode': return { value: bytes(args[0]).toString('utf8') };
      default: throw Error('unexpected host call ' + method);
    }
  }

  async function execute(code) {
    send(code);
    while (true) {
      const { value, done } = await stdout.next();
      if (done) throw Error('QuickJS exited');
      if (value === 'idle') break;
      send(JSON.stringify(await bridge(JSON.parse(value))));
    }
  }
  const dispatch = (op, args) => execute('dispatch("k",' + JSON.stringify(op) + ',' + JSON.stringify(JSON.stringify(args)) + ')');
  async function call(capability, member, ...args) {
    completed = null;
    const id = ++invocation;
    if (!member) await dispatch('activate', [id]);
    else await dispatch('invoke', [id, 'emby', capability + '@1', member, args]);
    while (replies.length) await dispatch('reply', replies.shift());
    assert.equal(completed?.[0], id);
    if (!completed[1]) throw Error((member || 'activate') + ' ' + completed[2].code);
    return JSON.parse(completed[2]);
  }
  const setup = { sources: { emby: manifest.sources[0] }, device: { platform, deviceId: 'test-' + platform },
    hostVersion: windows ? '0.1.7' : '0.1.8', pluginVersion: manifest.version, pluginID: 'emby', language: 'zh-Hans' };
  await execute('globalThis.__coda_host__={call:(_,name,raw,id)=>callNative(JSON.stringify([name,raw,id]))};');
  await execute('(0,eval)(' + JSON.stringify(prelude) + ')');
  await execute('globalThis.dispatch=__coda_setup__("k",' + JSON.stringify(setup) + ')');
  await execute('(0,eval)(' + JSON.stringify(script) + ')');
  await call();
  assert.deepEqual(Object.keys(registration.capabilities).sort(), [...manifest.sources[0].requires].sort());
  const signed = await call('auth', 'webLogin');
  await call('auth', 'restoreSession', signed.credentials);
  assert.equal(await call('auth', 'validate', signed.credentials), 'valid');
  const songs = await call('search', 'searchSongs', 'Coda', 20, 0);
  assert.ok(songs.items.length);
  const targets = songs.items;
  if (!live) {
    const partial = { ...targets.find(t => t.data.video), id: signed.credentials.userid + '.t.51', durationMs: 0 };
    const fallback = await call('playback.audio', 'getAudioSource', partial, 'standard');
    assert.equal(new URL(fallback.url).pathname, '/proxy/emby/Videos/51/stream');
    assert.equal(new URL(fallback.url).searchParams.get('MediaSourceId'), 'edition.51');
    assert.equal(fallback.durationMs, 99000);
    assert.equal(fallback.format, undefined);
    assert.equal(lookups, 2);
  }
  if (!live && !windows) {
    const shelves = await call('explore', 'getShelves');
    const shelf = shelves.find(item => item.id.endsWith('.video.8'));
    const groups = await call('explore', 'getSectionItems', shelf.id, 0, 20);
    assert.equal(groups.items.length, 2);
    const last = await call('catalog', 'getPlaylistDetail', { id: groups.items[1].id }, 200, 0);
    assert.equal(last.hasMore, false);
    assert.equal(last.songs.length, 1);
    assert.match(last.songs[0].id, /\.t\.60$/);
    const continuous = await call('playback.audio', 'getAudioSource', last.songs[0], 'standard');
    assert.equal(new URL(continuous.url).pathname, '/proxy/emby/play/video/opaque-60');
    assert.equal(continuous.boundedRanges, undefined);
    assert.equal(continuous.size, 154500000);
    const before = lookups;
    const [tier] = await call('playback.audio', 'qualityOptions', last.songs[0]);
    assert.match(tier.title, /10\.3 Mbps · 连续/);
    assert.equal(lookups, before);
    assert.doesNotMatch(JSON.stringify(tier), /opaque|api_key/);
    assert.equal(probes, 0);
    await call('auth', 'restoreSession', { ...signed.credentials, videoNode: 'edge.example.test' });
    const accelerated = await call('playback.audio', 'getAudioSource', last.songs[0], 'standard');
    assert.equal(probes, 1);
    assert.equal(new URL(accelerated.url).hostname, 'edge.example.test');
    assert.equal(new URL(accelerated.url).search, new URL(continuous.url).search);
    await call('auth', 'restoreSession', signed.credentials);
  }
  if (live) {
    const views = await call('library', 'getUserPlaylists');
    const liked = await call('library', 'getLikedSongs');
    const albums = await call('library', 'getUserAlbums');
    const artists = await call('library', 'getFollowedArtists');
    const home = await call('coda.home', 'getHomeFeed');
    assert.ok(home.videos.length && home.trending.length);
    assert.ok(liked.length && albums.length && artists.length);
    assert.ok(views.some(x => x.id.includes('.list.')));
    for (const list of views) assert.ok((await call('catalog', 'getPlaylistDetail', list)).songs.length);
    assert.ok((await call('catalog', 'getAlbumDetail', albums[0])).songs.length);
    assert.ok((await call('catalog', 'getArtistDetail', artists[0])).songs.length);
    assert.ok((await call('catalog', 'getArtistAlbums', artists[0], 20, 0)).items.length);
    assert.ok((await call('catalog', 'getArtistTracks', artists[0], 20, 0)).items.length);
    assert.equal((await call('songs', 'getSongs', targets)).length, targets.length);
    for (const [kind, term] of [['Albums', 'Test'], ['Artists', 'Test'], ['Playlists', 'Test']])
      assert.ok((await call('search', 'search' + kind, term, 10, 0)).items.length);
    console.log('library', { views: views.length, favorites: liked.length, albums: albums.length, artists: artists.length });
  }
  for (const track of targets) {
    const source = await call('playback.audio', 'getAudioSource', track, 'standard');
    const url = new URL(source.url);
    assert.equal(url.origin, new URL(login.address).origin);
    assert.ok(url.searchParams.has('api_key'));
    if (!live) {
      assert.equal(url.pathname, track.data.video ? '/proxy/emby/videos/5/original.mkv' : '/proxy/emby/Audio/4/stream.flac');
      assert.equal(source.boundedRanges, !windows && track.data.video ? true : undefined);
      continue;
    }
    await verifyStream(source, url);
  }
  if (live) {
    const video = targets.find(t => t.data.video);
    await call('auth', 'restoreSession', { ...signed.credentials, video: 'audio' });
    const audio = await call('playback.audio', 'getAudioSource', video, 'standard');
    assert.equal(audio.format, 'mp3');
    await verifyStream(audio, new URL(audio.url));
  }
  await call('auth', 'logout');
  if (live) {
    await call('auth', 'restoreSession', signed.credentials);
    assert.equal(await call('auth', 'validate', signed.credentials), 'invalid');
  }
  await dispatch('deactivate', []);
  console.log(platform, 'QuickJS', version, 'OK,', invocation, 'calls');
} finally {
  child?.stdin.end();
  rmSync(temp, { recursive: true, force: true });
}

async function verifyStream(source, url) {
  const direct = url.searchParams.get('Static') === 'true' || /\/original\./i.test(url.pathname);
  const data = await fetch(url, { headers: { Range: 'bytes=200000-204095' }, redirect: 'error',
    signal: AbortSignal.timeout(15000) });
  let range;
  if (direct) {
    assert.equal(data.status, 206);
    assert.equal(data.headers.get('Content-Range'), 'bytes 200000-204095/' + source.size);
    range = Buffer.from(await data.arrayBuffer());
    assert.equal(range.length, 4096);
  } else {
    assert.equal(data.status, 200);
    assert.equal(data.headers.get('Content-Type'), 'audio/mpeg');
    await data.body.cancel();
  }
  // Keep the authenticated URL out of command-line arguments and error messages.
  const media = Buffer.from(await (await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(30000) })).arrayBuffer());
  if (direct) assert.deepEqual(range, media.subarray(200000, 204096));
  if (direct) await seek(url);
  const file = join(temp, 'test.media');
  writeFileSync(file, media);
  const output = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name',
    '-of', 'json', '-i', file]);
  const pcm = execFileSync('ffmpeg', ['-nostdin', '-loglevel', 'error', '-ss', '62', '-i', file,
    '-map', '0:a:0', '-t', '1', '-ac', '1', '-ar', '44100', '-f', 's16le', '-']);
  assert.ok(pcm.length >= 86000 && pcm.some(x => x !== 0));
  const streams = JSON.parse(output).streams;
  assert.ok(streams.some(s => s.codec_type === 'audio'));
  if (!direct) assert.equal(streams.length, 1);
  console.log(source.title, source.format, data.status, streams.map(s => s.codec_name).join('+'));
}
