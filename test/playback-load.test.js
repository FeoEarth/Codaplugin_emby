// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { host, standard, user, result, video, song, trackInfo } from './host.js';
import { useWindows, windowBits } from '../src/transfer.js';

const rate = 10300000;
const Size = rate / 8 * 120;
const original = (Id, extra = {}) => trackInfo('mkv', 'aac', {
  Id, Size, ItemId: video.Id, SupportsDirectStream: true, SupportsTranscoding: false,
  ...extra
}).MediaSources[0];
const error = code => Object.assign(Error(), { code });

test('auto requires time to transfer bytes after the estimated per-request wait', () => {
  assert.equal(useWindows(windowBits, 500), true);
  assert.equal(useWindows(windowBits, 501), false);
  assert.equal(useWindows(windowBits + 1, 1), false);
  assert.equal(useWindows(1630000, 1518), false);
  assert.equal(useWindows(1630000, 167), true);
});

async function setup(resolve, opts = {}) {
  const h = host((url, init) => {
    if (url.pathname.endsWith('/Items')) return result([{ ...video, Size }, { ...song, Size }]);
    if (url.pathname.endsWith('/PlaybackInfo')) return resolve(url, init);
    return standard(url);
  }, [{ ...user, ...opts }]);
  const { credentials } = await h.auth.webLogin();
  const [item, music] = (await h.search.searchSongs('episode', 20, 0)).items;
  return { h, item, music, credentials };
}

test('video browsing requests a small Size field, never a stream lookup per row', async () => {
  const { h, item, music } = await setup(() => assert.fail());
  assert.match(item.title, /原片约 10\.3 Mbps/);
  assert.equal(music.title, song.Name);
  assert.deepEqual(Object.keys(item.data), ['video']);
  const params = h.requests.at(-1).url.searchParams;
  assert.equal(params.get('Fields'), 'DateCreated,Size');
  assert.doesNotMatch(JSON.stringify(item), /ticket|api_key|[Pp]ath/);
  const audio = await setup(() => assert.fail(), { audioOnly: true });
  assert.doesNotMatch(audio.item.title, /Mbps/);
  assert.equal(audio.h.requests.at(-1).url.searchParams.get('Fields'), 'DateCreated');
});

test('opening quality during a stalled transfer needs no network and cannot reuse a grant on replay', async () => {
  let session = 0;
  const { h, item, credentials } = await setup(() => {
    session++;
    if (session === 2) throw error('timeout');
    return { PlaySessionId: 'p' + session, MediaSources: [original('file')] };
  });
  const first = await h.audio.getAudioSource(item);
  assert.equal(new URL(first.url).searchParams.get('PlaySessionId'), 'p1');
  const before = h.requests.length;
  const [label] = await h.audio.qualityOptions(item);
  assert.match(label.title, /10\.3 Mbps/);
  assert.doesNotMatch(JSON.stringify(label), /api_key|p1|file|token/);
  label.title = 'edited';
  assert.notEqual((await h.audio.qualityOptions(item))[0].title, label.title);
  assert.equal(h.requests.length, before);
  await assert.rejects(h.audio.getAudioSource(item), { code: 'timeout' });
  await h.audio.qualityOptions(item);
  assert.equal(session, 3);
  const next = await h.audio.getAudioSource(item);
  assert.equal(new URL(next.url).searchParams.get('PlaySessionId'), 'p4');
  await h.auth.restoreSession(credentials);
  await h.audio.qualityOptions(item);
  assert.equal(session, 5);
  await assert.rejects(h.audio.qualityOptions({ ...item, id: 'other.t.5' }), { code: 'invalid-argument' });
  await h.auth.logout();
  await assert.rejects(h.audio.qualityOptions(item), { code: 'auth-required' });
});

test('a stale in-flight resolution cannot replace a refreshed quality label', async () => {
  let calls = 0;
  let start, finish;
  const ready = new Promise(resolve => { start = resolve; });
  const slow = new Promise(resolve => { finish = resolve; });
  const { h, item } = await setup(() => {
    if (++calls === 1) {
      start();
      return slow;
    }
    return { MediaSources: [original('new', { Size: 15000000 })] };
  });
  const old = h.audio.getAudioSource(item);
  await ready;
  await h.audio.getAudioSource({ ...item, refreshAudio: true });
  finish({ MediaSources: [original('old')] });
  await old;
  assert.match((await h.audio.qualityOptions(item))[0].title, /1\.0 Mbps/);
  assert.equal(calls, 2);
});

test('low-rate compatible alternatives use container rate, respect duration and keep the real audio bitrate', async () => {
  for (const extra of [{ Size: 22500000 }, { Size: undefined, Bitrate: 1500000 }]) {
    const { h, item } = await setup(() => ({ PlaySessionId: 'p', MediaSources: [
      original('4k'), original('otherCut', { Size: 2000000, RunTimeTicks: 150000000 }),
      original('notAllowed', { Size: 3000000, SupportsDirectStream: false }),
      original('small', { Container: 'mp4', ...extra })
    ] }));
    const source = await h.audio.getAudioSource(item);
    const url = new URL(source.url);
    assert.equal(url.searchParams.get('MediaSourceId'), 'small');
    assert.equal(url.searchParams.get('Static'), 'true');
    assert.equal(url.pathname, '/proxy/emby/Videos/5/stream.mp4');
    assert.equal(source.bitrate, 192000);
    assert.equal(source.size, extra.Size);
    assert.equal(source.boundedRanges, extra.Size ? true : undefined);
    assert.match((await h.audio.qualityOptions(item))[0].title, /1\.5 Mbps/);
  }
});

test('duplicate library refreshes share requests, including the artist compatibility fallback', async () => {
  const h = host(url => {
    if (url.pathname.endsWith('/Artists')) return 404;
    if (url.pathname.endsWith('/Items')) return result([]);
    return standard(url);
  });
  const { credentials } = await h.auth.webLogin();
  const initial = h.requests.length;
  const refresh = () => Promise.all([
    h.library.getLikedSongs(), h.library.getFollowedArtists(), h.library.getUserAlbums()
  ]);
  await Promise.all([refresh(), refresh()]);
  await refresh();
  assert.equal(h.requests.length - initial, 4);
  await h.auth.restoreSession(credentials);
  await refresh();
  assert.equal(h.requests.length - initial, 9);
});

test('a long MP4 with a large AAC sample table keeps the Matroska preference', async () => {
  const durationMs = 42 * 60 * 1000;
  const mp4 = original('long', { Size: 400000000, Container: 'mp4' });
  const mkv = original('matroska', { Size: 2000000000 });
  const sources = [mp4, mkv];
  const { h, item } = await setup(() => ({ MediaSources: sources }));
  assert.equal((await h.audio.getAudioSource({ ...item, durationMs })).format, 'mkv');
  sources.pop();
  assert.equal((await h.audio.getAudioSource({ ...item, durationMs })).format, 'mp4');
});

test('a remote static /Videos stream needs bound source, session, format and explicit Static=true', async () => {
  const params = '?MediaSourceId=m1&PlaySessionId=play&api_key=sample%2Btoken%3D';
  const remote = original('m1', { Protocol: 'Http', IsRemote: true });
  const { h, item } = await setup(() => ({ PlaySessionId: 'play', MediaSources: [remote] }));
  for (const path of ['/Videos/5/stream.mkv', '/Videos/5/stream']) {
    remote.DirectStreamUrl = path + params + '&Static=true';
    const { url } = await h.audio.getAudioSource(item);
    assert.equal(url, 'https://music.test:8920/proxy/emby' + remote.DirectStreamUrl);
    for (const bad of [path + params, path + params + '&Static=false',
      path.replace('/5/', '/6/') + params + '&Static=true',
      path + params.replace('m1', 'm2') + '&Static=true',
      path + params.replace('play', 'wrong') + '&Static=true',
      '/Videos/5/stream.mp4' + params + '&Static=true']) {
      remote.DirectStreamUrl = bad;
      await assert.rejects(h.audio.getAudioSource(item), { code: 'no-stream' });
    }
  }
});

test('series cards are shared only for the same view and page of this login', async () => {
  const h = host(url => {
    if (url.pathname.endsWith('/Views')) return result([{ Id: 'tv', CollectionType: 'tvshows', Name: 'TV' }]);
    if (url.pathname.endsWith('/Items')) {
      const offset = url.searchParams.get('StartIndex');
      return { Items: [{ Type: 'Series', Id: 's' + offset }], TotalRecordCount: 2 };
    }
    return standard(url);
  });
  await h.auth.webLogin();
  const explore = h['explore@1'];
  const view = (await explore.getShelves()).find(x => x.id.endsWith('.video.tv'));
  const cards = offset => explore.getSectionItems(view.id, offset, 1);
  const before = h.requests.length;
  await Promise.all([cards(0), cards(0)]);
  assert.match((await cards(0)).items[0].id, /\.s0$/);
  assert.match((await cards(1)).items[0].id, /\.s1$/);
  assert.equal(h.requests.length - before, 3);
  assert.doesNotMatch(h.requests.at(-1).url.searchParams.get('Fields'), /Overview/);
});
