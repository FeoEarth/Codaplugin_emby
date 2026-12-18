// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { host, user, standard, result, video, song, trackInfo } from './host.js';

const ticket = '/play/video/ticket_42-xy?api_key=sample%2Btoken%3D';
const mkv = overrides => trackInfo('mkv', 'aac', {
  ItemId: video.Id, DirectStreamUrl: ticket, SupportsDirectStream: true, SupportsTranscoding: false,
  Size: 154500000, MediaStreams: [{ Type: 'Video', Codec: 'h264' },
    { Type: 'Audio', Index: 1, Codec: 'aac', BitRate: 128000 }], ...overrides
});

async function session(info, options = {}) {
  const h = host(url => {
    if (url.pathname.endsWith('/PlaybackInfo')) return info;
    if (url.pathname.endsWith('/Items')) return result([video]);
    return standard(url);
  }, [{ ...user, ...options }]);
  const { credentials } = await h.auth.webLogin();
  const item = (await h.search.searchSongs('Episode', 10, 0)).items[0];
  return { h, item, credentials };
}

test('high bitrate video uses continuous reads while preserving the issued ticket, size and audio bitrate', async () => {
  for (const path of [ticket, '/emby' + ticket, 'https://music.test:8920/proxy/emby' + ticket]) {
    const { h, item, credentials } = await session(mkv({ DirectStreamUrl: path }));
    await h.auth.restoreSession(credentials);
    const source = await h.audio.getAudioSource(item);
    assert.equal(source.url, 'https://music.test:8920/proxy/emby' + ticket);
    assert.equal(source.boundedRanges, undefined);
    assert.equal(source.bitrate, 128000);
    assert.equal(source.size, 154500000);
    assert.equal(source.durationMs, 120000);
    assert.ok(!h.requests.some(r => r.url.pathname.includes('/play/')));
    assert.doesNotMatch(JSON.stringify([item, credentials]), /ticket_42/);
  }
});

test('opaque grants never select another origin, account, item, arbitrary path or unapproved query', async () => {
  for (const path of ['https://other.test' + ticket, '//other.test' + ticket, '/proxy' + ticket,
    ticket.replace('sample', 'wrong'), ticket + '&UserId=000', ticket + '#anchor', ticket + '&api_key=x',
    ticket.replace('ticket_', 'other%2f'), ticket.replace('ticket_', '../')]) {
    const { h, item } = await session(mkv({ DirectStreamUrl: path, IsRemote: true }));
    await assert.rejects(h.audio.getAudioSource(item), { code: 'no-stream' });
  }
  for (const fields of [{ ItemId: undefined }, { ItemId: '6' }, { SupportsDirectStream: false },
    { SupportsDirectStream: undefined }]) {
    const { h, item } = await session(mkv({ ...fields, IsRemote: true }));
    await assert.rejects(h.audio.getAudioSource(item), { code: 'no-stream' });
  }
});

test('auto uses the whole container rate and both overrides survive restore without crossing accounts', async () => {
  const onePerSecond = 120 * 256 * 1024;
  for (const [Size, videoRead, expected] of [
    [onePerSecond, undefined, true], [onePerSecond + 1, undefined, undefined],
    [onePerSecond, 'continuous', undefined], [onePerSecond * 4, 'ranges', true],
    [undefined, 'ranges', undefined], [onePerSecond * 4, 'invalid', undefined]
  ]) {
    const { h, item, credentials } = await session(mkv({ Size }), { videoRead });
    await h.auth.restoreSession(credentials);
    assert.equal((await h.audio.getAudioSource(item)).boundedRanges, expected);
    if (videoRead === 'invalid') assert.equal(credentials.videoRead, undefined);
    if (videoRead === 'ranges' && Size) {
      const { videoRead: ignored, ...old } = credentials;
      await h.auth.restoreSession(old);
      assert.equal((await h.audio.getAudioSource(item)).boundedRanges, undefined);
    }
  }
});

test('range overrides cannot affect music, plain HTTP, transcodes or audio-only restrictions', async () => {
  const restricted = await session(mkv({}), { videoRead: 'continuous', audioOnly: true });
  await assert.rejects(restricted.h.audio.getAudioSource(restricted.item), { code: 'unsupported' });
  const plain = await session(mkv({}), { address: 'http://music.test:8096', allowHttp: true, videoRead: 'ranges' });
  assert.equal((await plain.h.audio.getAudioSource(plain.item)).boundedRanges, undefined);
  const h = host(standard, [{ ...user, videoRead: 'ranges' }]);
  await h.auth.webLogin();
  const audio = await h.audio.getAudioSource((await h.library.getLikedSongs())[0]);
  assert.equal(audio.format, 'flac');
  assert.equal(audio.boundedRanges, undefined);
  const converted = await session(mkv({ SupportsTranscoding: true }), { audioOnly: true, videoRead: 'ranges' });
  const source = await converted.h.audio.getAudioSource(converted.item);
  assert.equal(source.format, 'mp3');
  assert.equal(source.boundedRanges, undefined);
  assert.doesNotMatch(source.url, /ticket_42/);
});

const series = { Id: 's_1', Name: 'Episodes', Type: 'Series', IsFolder: true, MediaType: 'Video',
  RecursiveItemCount: 23 };
const movie = { ...video, Type: 'Movie', Id: 'm1' };
function compatibilityServer(url) {
  const q = url.searchParams;
  if (url.pathname.endsWith('/Views')) return result([{ Id: 'tv', CollectionType: 'tvshows', Name: 'Shows' }]);
  if (url.pathname.endsWith('/Artists')) return 404;
  if (!url.pathname.endsWith('/Items')) return standard(url);
  const offset = Number(q.get('StartIndex'));
  const size = Number(q.get('Limit'));
  if (q.get('ParentId') === 's_1') {
    const episodes = Array.from({ length: 23 }, (_, n) => ({ ...video, Id: 'ep_' + n }));
    return { Items: episodes.slice(offset, offset + size), TotalRecordCount: 23 };
  }
  if (q.get('ParentId') === 'tv')
    return { Items: [series, { ...series, Id: 's_2' }].slice(offset, offset + size), TotalRecordCount: 2 };
  if (q.has('IsFavorite')) return { Items: [{ ...movie, UserData: { IsFavorite: false } }], TotalRecordCount: 125000 };
  return { Items: [series, movie], TotalRecordCount: 125000 };
}

test('ignored filters cannot make an account scan the entire server or expose folders as tracks', async () => {
  const h = host(compatibilityServer);
  await h.auth.webLogin();
  const before = h.requests.length;
  const views = await h.library.getUserPlaylists();
  assert.equal(h.requests.length - before, 2);
  assert.equal(views.some(item => item.id.includes('.list.')), false);
  assert.equal((await h.library.getLikedSongs()).length, 0);
  assert.equal((await h.library.getUserAlbums()).length, 0);
  assert.equal((await h.library.getFollowedArtists()).length, 0);
  assert.equal(h.requests.length - before, 6);
  assert.equal((await h.search.searchAlbums('a', 20, 0)).hasMore, false);
  assert.equal((await h.search.searchArtists('a', 20, 0)).items.length, 0);
  const results = await h.search.searchSongs('a', 20, 0);
  assert.equal(results.items.length, 1);
  assert.match(results.items[0].id, /\.t\.m1$/);
  const feed = await h['coda.home@1'].getHomeFeed();
  assert.equal(feed.trending.length, 0);
  assert.ok(!feed.videos.some(row => row.id.endsWith('.s_1')));
});

test('a series-only TV view offers real episodes and paged series cards without a per-series fanout', async () => {
  const h = host(compatibilityServer);
  await h.auth.webLogin();
  const explore = h['explore@1'];
  const view = (await explore.getShelves()).find(x => x.id.endsWith('.video.tv'));
  const before = h.requests.length;
  const preview = await h.catalog.getPlaylistDetail(view);
  assert.equal(preview.songs.length, 23);
  assert.equal(h.requests.length - before, 2);
  assert.match(preview.songs[0].id, /\.t\.ep_0$/);
  const page = await explore.getSectionItems(view.id, 0, 1);
  assert.equal(page.hasMore, true);
  assert.match(page.items[0].id, /\.series\.s_1$/);
  const next = await explore.getSectionItems(view.id, 1, 1);
  assert.equal(next.hasMore, false);
  assert.match(next.items[0].id, /\.series\.s_2$/);
  const episodes = await h.catalog.getPlaylistDetail(page.items[0], 20, 0);
  assert.equal(episodes.hasMore, true);
  const end = await h.catalog.getPlaylistDetail(page.items[0], 20, 20);
  assert.equal(end.songs.length, 3);
  assert.match(end.songs[2].id, /\.t\.ep_22$/);
  const card = (await h.search.searchPlaylists('Episodes', 10, 0)).items[0];
  assert.equal(card.id, page.items[0].id);
  await assert.rejects(h.catalog.getPlaylistDetail({ id: 'other.series.s_1' }), { code: 'invalid-argument' });
});

test('a missing remote logout endpoint reports unsupported and never prevents local logout', async () => {
  const h = host(url => url.pathname.endsWith('/Sessions/Logout') ? 404 : standard(url));
  const { credentials } = await h.auth.webLogin();
  await assert.rejects(h.auth.revoke(credentials), { code: 'unsupported' });
  await h.auth.logout();
  await assert.rejects(h.audio.getAudioSource(song), { code: 'auth-required' });
});

test('the Android quality label describes the first embedded track and chosen transport', async () => {
  const info = mkv({ MediaStreams: [
    { Type: 'Audio', IsExternal: true, Codec: 'opus' },
    { Type: 'Audio', Codec: 'eac3' }, { Type: 'Audio', Codec: 'aac' }
  ] });
  for (const [videoRead, label] of [['ranges', '分段'], ['continuous', '连续']]) {
    const { h, item } = await session(info, { videoRead });
    const options = await h.audio.qualityOptions(item);
    assert.equal(options[0].title, '视频原声 · MKV · 首轨 EAC3 · 原片约 10.3 Mbps · ' + label);
    assert.doesNotMatch(JSON.stringify(options), /ticket|api_key/);
  }
});

test('a server ignoring StartIndex cannot make account retrieval loop over identical pages', async () => {
  const h = host(url => url.pathname.endsWith('/Items')
    ? { Items: [song], TotalRecordCount: 90000 } : standard(url));
  await h.auth.webLogin();
  const before = h.requests.length;
  const liked = await h.library.getLikedSongs();
  assert.equal(liked.length, 1);
  assert.equal(h.requests.length - before, 2);
});
