// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { host, standard, result, song, video, user, authenticated } from './host.js';

const base = 'https://music.test:8920/proxy/emby';
const token = encodeURIComponent(authenticated.AccessToken);
const raw = { Id: 'v1', ItemId: '5', Protocol: 'File', Container: 'mp4',
  SupportsDirectStream: true, SupportsTranscoding: false,
  MediaStreams: [{ Type: 'Video', Codec: 'h264' }, { Type: 'Audio', Index: 1, Codec: 'aac' }] };
const info = (source = {}, overrides = {}) => ({ PlaySessionId: 'session',
  MediaSources: [{ ...raw, ...source }], ...overrides });
const remote = { Protocol: 'Http', IsRemote: true, Path: 'https://storage.invalid/private' };

async function open(reply, options = {}) {
  const { platform = 'android', item = video, detail = 404, audioOnly = false, policy } = options;
  const h = host((url, init) => {
    if (url.pathname.endsWith('/AuthenticateByName') && policy)
      return { ...authenticated, User: { ...authenticated.User, Policy: policy } };
    if (url.pathname.endsWith('/PlaybackInfo')) return typeof reply === 'function' ? reply(url, init) : reply;
    if (url.pathname.endsWith('/Users/001/Items/5')) return detail;
    if (url.pathname.endsWith('/Items')) return result([item]);
    return standard(url);
  }, [{ ...user, audioOnly }], platform);
  const { credentials } = await h.auth.webLogin();
  await h.auth.restoreSession(credentials);
  const [track] = await h.library.getLikedSongs();
  return { h, track, resolve: () => h.audio.getAudioSource(track),
    calls: () => h.requests.filter(r => r.url.pathname.endsWith('/PlaybackInfo')) };
}

for (const platform of ['android', 'windows', 'ios', 'macos']) {
  test(platform + ' incomplete video metadata still reaches the native player', async () => {
    for (const [fields, suffix] of [
      [{ MediaStreams: [{ Type: 'Video', Codec: 'hevc' }] }, '.mp4'],
      [{ Container: 'matroska', MediaStreams: [] }, '.mkv'],
      [{ Container: ' AVI ', MediaStreams: [null, { Type: 'audio', Codec: 'AC3' }] }, '.avi'],
      [{ Container: 'mpegts' }, '.ts'],
      [{ Container: 'video/mp4' }, '.mp4'],
      [{ Container: null, MediaStreams: null }, ''],
      [{ Container: '../a?secret=yes', Id: 'video.1:4' }, ''],
      [{ Container: 'mov', MediaStreams: [{ Type: 'Audio', Codec: 'unknown' }] }, '.mov'],
      [{ Container: 'mkv', MediaStreams: [{ Type: 'Audio', Codec: 'dts' }] }, '.mkv']
    ]) {
      const { resolve, calls } = await open(info(fields), { platform });
      const output = await resolve();
      const url = new URL(output.url);
      assert.equal(url.origin + url.pathname, base + '/Videos/5/stream' + suffix);
      assert.equal(url.searchParams.get('Static'), 'true');
      assert.equal(url.searchParams.get('MediaSourceId'), fields.Id || 'v1');
      assert.equal(url.searchParams.get('api_key'), authenticated.AccessToken);
      assert.equal(output.format, suffix.slice(1) || undefined);
      assert.doesNotMatch(output.url, /secret|\.undefined/);
      assert.equal(calls().length, 1);
    }
  });

  test(platform + ' never overrides audio-only, account policy or explicit direct denial', async () => {
    const no = await open(info({ SupportsDirectStream: false }), { platform });
    await assert.rejects(no.resolve(), { code: 'no-stream' });
    assert.equal(no.calls().length, 1);
    const restricted = await open(info({ Container: 'mkv', SupportsTranscoding: true }),
      { platform, policy: { EnableAudioPlaybackTranscoding: false } });
    assert.equal(new URL((await restricted.resolve()).url).searchParams.get('Static'), 'true');
    const audio = await open(info({ Container: 'mkv' }), { platform, audioOnly: true });
    await assert.rejects(audio.resolve(), { code: 'unsupported' });
    const converted = await open(info({ Container: 'avi', SupportsTranscoding: true }), { platform, audioOnly: true });
    const url = new URL((await converted.resolve()).url);
    assert.equal(url.pathname, '/proxy/emby/Audio/5/stream.mp3');
    assert.equal(url.searchParams.get('Static'), 'false');
  });
}

test('prefer an advertised audio track over an incomplete source, even if it costs more bytes', async () => {
  const data = info({ Id: 'partial', MediaStreams: [{ Type: 'Video' }], Size: 2000 });
  data.MediaSources.push({ ...raw, Size: 5000000 });
  const { resolve } = await open(data);
  assert.equal(new URL((await resolve()).url).searchParams.get('MediaSourceId'), 'v1');
});

test('missing source id only uses server default for one explicitly authorized, bound source', async () => {
  const unnumbered = info({ Id: undefined });
  const { resolve } = await open(unnumbered);
  assert.equal(new URL((await resolve()).url).searchParams.has('MediaSourceId'), false);
  for (const data of [info({ Id: '', ItemId: undefined }), info({ Id: undefined, SupportsDirectStream: undefined }),
    info({ Id: 'wrong?id' }), info({ Id: '../5' }), { MediaSources: [...unnumbered.MediaSources, { ...raw, Id: '' }] }]) {
    const h = await open(data);
    await assert.rejects(h.resolve(), { code: 'no-stream' });
  }
});

test('valid remote grants work with proxy prefixes, omitted session, tag and Static=True', async () => {
  const prefix = '/proxy/emby/Videos/5/stream.mp4?Static=True&Tag=v2&StartTimeTicks=0&api_key=' + token;
  const h = await open(info({ ...remote, DirectStreamUrl: prefix, Container: 'mov,mp4' }));
  const output = await h.resolve();
  const u = new URL(output.url);
  assert.equal(output.format, 'mp4');
  assert.equal(u.pathname, '/proxy/emby/Videos/5/stream.mp4');
  assert.equal(u.searchParams.get('MediaSourceId'), 'v1');
  assert.equal(u.searchParams.get('PlaySessionId'), 'session');
  assert.equal(u.searchParams.get('api_key'), authenticated.AccessToken);
  assert.equal(u.searchParams.get('Tag'), 'v2');
  const plain = '/videos/5/original.mp4?MediaSourceId=v1&PlaySessionId=session';
  const unsigned = await open(info({ ...remote, DirectStreamUrl: plain }));
  assert.equal((await unsigned.resolve()).url, base + plain + '&api_key=' + token);
  const forbidden = await open(info({ ...remote, DirectStreamUrl: plain, AddApiKeyToDirectStreamUrl: false }));
  await assert.rejects(forbidden.resolve(), { code: 'no-stream' });
  const ticket = '/play/video/approved?api_key=' + token;
  const permitted = await open(info({ ...remote, DirectStreamUrl: ticket }, { PlaySessionId: undefined }));
  assert.equal((await permitted.resolve()).url, base + ticket);
  const bySource = '/videos/5/original.mp4?MediaSourceId=v1&api_key=' + token;
  const version = await open(info({ ...remote, ItemId: undefined, Container: undefined, DirectStreamUrl: bySource }));
  assert.equal((await version.resolve()).url, base + bySource + '&PlaySessionId=session');
});

test('Apple prefers an explicitly available conversion over a last-resort incompatible edition', async () => {
  const data = info({ Container: 'mkv' });
  data.MediaSources.push({ ...raw, Id: 'v2', Container: 'ts', SupportsTranscoding: true });
  const { resolve } = await open(data, { platform: 'ios' });
  const url = new URL((await resolve()).url);
  assert.equal(url.pathname, '/proxy/emby/Audio/5/stream.mp3');
  assert.equal(url.searchParams.get('MediaSourceId'), 'v2');
});

test('a partial response never permits a wrong source, account, tag, redirect or server', async () => {
  const route = '/Videos/5/stream.mp4?Static=true&api_key=' + token;
  for (const path of [route + '&Tag=../bad', route + '&Tag=a&TAG=b', route + '&StartTimeTicks=42',
    route + '&PlaySessionId=other', route + '&MediaSourceId=other', route + '&UserId=other',
    route + '&Redirect=https://bad.test', '/proxy/emby2' + route, 'https://bad.test' + route]) {
    const h = await open(info({ ...remote, DirectStreamUrl: path }));
    await assert.rejects(h.resolve(), { code: 'no-stream' });
    assert.ok(h.h.requests.every(r => r.url.href.startsWith(base + '/')));
  }
  for (const override of [{ ItemId: 'other' }, { ServerId: 'other' }]) {
    const h = await open(info({}, override));
    await assert.rejects(h.resolve(), { code: 'invalid-response' });
    assert.equal(h.calls().length, 1);
  }
});

test('only absent or empty video PlaybackInfo uses one coalesced POST to the same endpoint', async () => {
  for (const initial of [404, 405, {}, { MediaSources: [] }]) {
    const { h, track, resolve, calls } = await open((url, init) => init.method === 'POST' ? info() : initial);
    const [, source] = await Promise.all([h.audio.qualityOptions(track), resolve()]);
    assert.equal(source.format, 'mp4');
    const [get, post] = calls();
    assert.equal(calls().length, 2);
    assert.equal(post.url.href, get.url.href);
    assert.equal(post.url.href, base + '/Items/5/PlaybackInfo?UserId=001');
    assert.equal(post.init.headers['X-Emby-Token'], authenticated.AccessToken);
    assert.equal(post.init.redirect, 'manual');
    assert.equal(post.init.json.UserId, '001');
    assert.equal(post.init.json.AutoOpenLiveStream, false);
  }
  const audioOnly = await open((url, init) => init.method === 'POST' ? info({ SupportsTranscoding: true }) : 405,
    { audioOnly: true });
  assert.equal((await audioOnly.resolve()).format, 'mp3');
  assert.equal(audioOnly.calls()[1].init.json.EnableDirectStream, false);
});

test('never retry permission failures, explicit errors, live streams, throttling or missing music', async () => {
  for (const [input, code, item] of [[401, 'auth-required'], [403, 'forbidden'], [429, 'rate-limited'],
    [503, 'unavailable'], [{ ErrorCode: 'NotAllowed' }, 'rejected'], [info({ IsInfiniteStream: true }), 'no-stream'],
    [info({ RequiresOpening: true }), 'no-stream'], [info({ RequiresClosing: true }), 'no-stream'],
    [404, 'not-found', song]]) {
    const h = await open(input, { item });
    await assert.rejects(h.resolve(), { code });
    assert.equal(h.calls().length, 1);
  }
  const h = await open(404);
  await assert.rejects(h.resolve(), { code: 'not-found' });
  assert.equal(h.calls().length, 2);
});

test('missing duration is recovered by matching version, never fabricated or copied from another item', async () => {
  const item = { ...video, RunTimeTicks: undefined };
  const detail = { ...video, MediaSources: [{ Id: 'other', RunTimeTicks: 44000000 },
    { Id: 'v1', RunTimeTicks: 1280000000 }] };
  for (const [response, expected] of [[detail, 128000], [video, 120000], [404, undefined], [item, undefined]]) {
    const { h, resolve } = await open(info(), { item, detail: response });
    const output = await resolve();
    assert.equal(output.durationMs, expected);
    assert.equal(h.requests.at(-1).url.pathname, '/proxy/emby/Users/001/Items/5');
  }
  const wrong = await open(info(), { item, detail: { ...video, Id: '8' } });
  await assert.rejects(wrong.resolve(), { code: 'invalid-response' });
  const denied = await open(info(), { item, detail: 403 });
  await assert.rejects(denied.resolve(), { code: 'forbidden' });
  const given = await open(info({}, { RunTimeTicks: 1230000000 }), { item });
  assert.equal((await given.resolve()).durationMs, 123000);
  assert.ok(given.h.requests.at(-1).url.pathname.endsWith('/PlaybackInfo'));
});
