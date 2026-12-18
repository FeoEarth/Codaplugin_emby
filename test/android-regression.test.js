import { test } from 'node:test';
import assert from 'node:assert/strict';
import { host, user, standard, song, video, result, trackInfo } from './host.js';

const views = result([{ Id: 'v_1', CollectionType: 'tvshows', Name: 'Shows' },
  { Id: 'v_2', CollectionType: 'tvshows', Name: 'Shows' }]);
function collection(total, cap = 200, counts = true) {
  return (url, init) => {
    if (url.pathname.endsWith('/Views')) return views;
    const q = url.searchParams;
    if (url.pathname.endsWith('/Items')) {
      if (q.get('IncludeItemTypes')) return result([]);
      const start = Number(q.get('StartIndex'));
      const length = Math.max(0, Math.min(total - start, Number(q.get('Limit')), cap));
      const Items = Array.from({ length }, (_, i) => ({ ...video, Id: String(start + i + 1) }));
      return counts ? { Items, TotalRecordCount: total } : { Items };
    }
    return standard(url);
  };
}

test('Android opens one 50-item block, coalesces callers and pages through the whole library in Explore', async () => {
  const h = host(collection(14017));
  await h.auth.webLogin();
  const explorer = h['explore@1'];
  const lists = await h.library.getUserPlaylists();
  const shelves = await explorer.getShelves();
  assert.equal(new Set(shelves.map(x => x.title)).size, shelves.length);
  const list = lists.find(x => x.id.endsWith('.video.v_1'));
  assert.ok(shelves.some(x => x.id === list.id));
  const before = h.requests.length;
  const [a, b] = await Promise.all([h.catalog.getPlaylistDetail(list), h.catalog.getPlaylistDetail(list)]);
  assert.equal(a.songs.length, 50);
  assert.equal(a.total, 50);
  assert.equal(a.hasMore, false);
  assert.equal(b.songs[1].id, a.songs[1].id);
  assert.equal(h.requests.length - before, 1);
  assert.equal(h.requests.at(-1).url.searchParams.get('Limit'), '50');
  assert.equal(h.requests.at(-1).url.searchParams.get('EnableUserData'), 'false');
  const page = await explorer.getSectionItems(list.id, 0, 50);
  assert.equal(page.items.length, 50);
  assert.equal(page.total, 281);
  assert.equal(page.hasMore, true);
  assert.equal(page.items[0].id, list.id);
  assert.match(page.items[1].title, /51–100/);
  const end = await explorer.getSectionItems(list.id, 250, 50);
  assert.equal(end.hasMore, false);
  assert.equal(end.items.length, 31);
  assert.match(end.items.at(-1).title, /14001–14017/);
  assert.equal(h.requests.length - before, 1);
  const last = await h.catalog.getPlaylistDetail({ id: end.items.at(-1).id });
  assert.equal(last.songs.length, 17);
  assert.match(last.songs[0].id, /\.t\.14001$/);
  assert.match(last.songs.at(-1).id, /\.t\.14017$/);
  assert.equal(last.offset, 0);
  assert.equal(last.hasMore, false);
  assert.equal(h.requests.length - before, 2);
});

test('a short server page can fill a block and an unknown total still exposes later blocks', async () => {
  const short = host(collection(137, 17));
  await short.auth.webLogin();
  const view = (await short.library.getUserPlaylists()).at(-1);
  const shelf = await short['explore@1'].getSectionItems(view.id, 0, 8);
  assert.equal(shelf.items.length, 3);
  const middle = await short.catalog.getPlaylistDetail(shelf.items[1]);
  assert.equal(middle.songs.length, 50);
  assert.match(middle.songs[0].id, /\.t\.51$/);
  assert.match(middle.songs.at(-1).id, /\.t\.100$/);
  assert.equal(middle.hasMore, false);
  const h = host(collection(62, 200, false));
  await h.auth.webLogin();
  const item = (await h.library.getUserPlaylists()).at(-1);
  const first = await h['explore@1'].getSectionItems(item.id, 0, 20);
  assert.equal(first.hasMore, true);
  assert.equal(first.before, '1');
  const second = await h['explore@1'].getSectionItems(item.id, Number(first.before), 20);
  assert.equal(second.hasMore, false);
  assert.equal(second.items[0].trackCount, 12);
  const before = h.requests.length;
  assert.equal((await h.catalog.getPlaylistDetail(second.items[0])).songs.length, 12);
  assert.equal(h.requests.length, before);
  await assert.rejects(h.catalog.getPlaylistDetail({ id: item.id.replace('.video.', '.videoPage99999999.') }),
    { code: 'invalid-argument' });
});

test('failed list requests are retriable and cached rows never cross login sessions', async () => {
  let fail = true;
  const data = collection(51);
  const h = host(url => {
    if (fail && url.searchParams.has('ParentId')) {
      fail = false;
      throw Object.assign(Error(), { code: 'timeout' });
    }
    return data(url);
  });
  const { credentials } = await h.auth.webLogin();
  const view = (await h.library.getUserPlaylists()).at(-1);
  await assert.rejects(h.catalog.getPlaylistDetail(view), { code: 'timeout' });
  assert.equal((await h.catalog.getPlaylistDetail(view)).songs.length, 50);
  const card = (await h['explore@1'].getSectionItems(view.id, 0, 8)).items[1];
  await assert.rejects(h.catalog.getPlaylistDetail({ id: card.id.replace(/^[^.]+/, 'foreign') }), { code: 'invalid-argument' });
  const before = h.requests.length;
  await h.auth.restoreSession(credentials);
  await h.catalog.getPlaylistDetail(view);
  assert.equal(h.requests.slice(before).filter(r => r.url.searchParams.has('ParentId')).length, 1);
  await h.auth.logout();
  await assert.rejects(h.catalog.getPlaylistDetail(view), { code: 'auth-required' });
});

test('a video-only home avoids redundant browse and playlist queries', async () => {
  const h = host(collection(61));
  await h.auth.webLogin();
  await h.library.getUserPlaylists();
  await h['coda.home@1'].getHomeFeed();
  const before = h.requests.length;
  await h['coda.browse@1'].getNewAlbums(20, 0);
  await h['coda.browse@1'].getTopArtists(20);
  for (const key of ['lists', 'views', 'favorites']) await h['explore@1'].getSectionItems(key, 0, 50);
  assert.equal(h.requests.length, before);
});

const source = (overrides = {}) => trackInfo('mkv', 'aac', {
  MediaStreams: [{ Type: 'Video', Codec: 'h264' }, { Type: 'Audio', Codec: 'aac' }],
  DirectStreamUrl: '/videos/5/original.mkv?MediaSourceId=mediasource_4&PlaySessionId=play123&api_key=sample%2Btoken%3D',
  ...overrides
});
async function open(info, { platform = 'android', address = user.address, audioOnly = false } = {}) {
  const h = host(url => {
    if (url.pathname.endsWith('/PlaybackInfo')) return info;
    if (url.pathname.endsWith('/Items')) return result([video, song]);
    return standard(url);
  }, [{ ...user, address, allowHttp: true, audioOnly }], platform);
  await h.auth.webLogin();
  return { h, item: (await h.library.getLikedSongs())[0] };
}

test('bounded ranges require a finite direct HTTPS video and Android', async () => {
  for (const [overrides, options, expected] of [
    [{}, {}, true], [{ DirectStreamUrl: undefined }, {}, true],
    [{ Size: undefined }, {}, undefined], [{ Size: 0 }, {}, undefined],
    [{}, { audioOnly: true }, undefined], [{}, { platform: 'windows' }, undefined],
    [{}, { address: 'http://nas.test:8096/proxy' }, undefined]
  ]) {
    const { h, item } = await open(source(overrides), options);
    const reply = await h.audio.getAudioSource(item);
    assert.equal(reply.boundedRanges, expected);
    if (expected) assert.equal(reply.size, 9000000);
  }
});

test('in-flight quality and playback requests share a grant lookup without retaining it', async () => {
  const { h, item } = await open(source());
  const hits = () => h.requests.filter(r => r.url.pathname.endsWith('/PlaybackInfo')).length;
  const [quality, audio] = await Promise.all([h.audio.qualityOptions(item), h.audio.getAudioSource(item)]);
  assert.equal(hits(), 1);
  assert.equal(quality[0].url, undefined);
  assert.equal(audio.boundedRanges, true);
  await h.audio.getAudioSource(item);
  assert.equal(hits(), 2);
  await Promise.all([h.audio.getAudioSource(item), h.audio.getAudioSource({ ...item, refreshAudio: true })]);
  assert.equal(hits(), 4);
});

test('source selection prioritizes an accessible first audio track, then the smaller video', async () => {
  const info = source({ Id: 'secondAudio', Size: 1000, MediaStreams: [
    { Type: 'Audio', Codec: 'dts', Index: 1 }, { Type: 'Audio', Codec: 'aac', Index: 2 }
  ] });
  info.MediaSources.push(source({ Id: 'large', Size: 9000000 }).MediaSources[0],
    source({ Id: 'small', Size: 3000000 }).MediaSources[0]);
  const { h, item } = await open(info);
  const audio = await h.audio.getAudioSource(item);
  assert.equal(new URL(audio.url).searchParams.get('MediaSourceId'), 'small');
  assert.equal(audio.size, 3000000);
});

test('Android matches the requested cut before preferring a Matroska container over MP4', async () => {
  const info = source({ Id: 'trailer', Size: 100, RunTimeTicks: 150000000 });
  info.MediaSources.push(source({ Id: 'mp4', Size: 200, Container: 'mp4', RunTimeTicks: video.RunTimeTicks }).MediaSources[0]);
  const select = async () => {
    const { h, item } = await open(info);
    const reply = await h.audio.getAudioSource(item);
    return new URL(reply.url).searchParams.get('MediaSourceId');
  };
  assert.equal(await select(), 'mp4');
  info.MediaSources.push(source({ Id: 'mkv', Size: 300, RunTimeTicks: video.RunTimeTicks + 1000000,
    DefaultAudioStreamIndex: 2,
    MediaStreams: [{ Type: 'Audio', Index: 1, Codec: 'aac' }, { Type: 'Audio', Index: 2, Codec: 'aac' }]
  }).MediaSources[0]);
  assert.equal(await select(), 'mkv');
});

test('TS variants on servers without transcoding can reach the native probe', async () => {
  for (const container of ['ts', 'mts', 'm2ts']) {
    const info = source({ Container: container, SupportsTranscoding: false,
      DirectStreamUrl: source().MediaSources[0].DirectStreamUrl.replace('.mkv', '.' + container) });
    const { h, item } = await open(info);
    const audio = await h.audio.getAudioSource(item);
    assert.ok(new URL(audio.url).pathname.endsWith('/original.' + container));
    assert.equal(audio.boundedRanges, true);
  }
});

test('remote storage needs explicit direct rights and never follows a conflicting grant', async () => {
  const remote = { IsRemote: true, Protocol: 'Http', Path: 'https://storage.invalid/object',
    SupportsDirectStream: true, SupportsTranscoding: false };
  const { h, item } = await open(source(remote));
  const audio = await h.audio.getAudioSource(item);
  assert.equal(new URL(audio.url).pathname, '/proxy/emby/videos/5/original.mkv');
  assert.equal(new URL(audio.url).origin, new URL(user.address).origin);
  assert.doesNotMatch(JSON.stringify(audio), /storage\.invalid/);
  const granted = source().MediaSources[0].DirectStreamUrl;
  for (const override of [{ SupportsDirectStream: false }, { SupportsDirectStream: undefined },
    { DirectStreamUrl: 'https://storage.invalid' + granted },
    { DirectStreamUrl: granted.replace('play123', 'other') }]) {
    const testCase = await open(source({ ...remote, ...override }));
    await assert.rejects(testCase.h.audio.getAudioSource(testCase.item), { code: 'no-stream' });
  }
  const noUrl = source({ ...remote, DirectStreamUrl: undefined });
  const permitted = await open(noUrl);
  const url = new URL((await permitted.h.audio.getAudioSource(permitted.item)).url);
  assert.equal(url.href.startsWith('https://music.test:8920/proxy/emby/Videos/5/stream.mkv?'), true);
  assert.equal(url.searchParams.get('PlaySessionId'), 'play123');
  assert.equal(url.searchParams.get('MediaSourceId'), 'mediasource_4');
  assert.equal(url.searchParams.get('EnableRemoteMedia'), 'false');
  assert.ok(!url.href.includes('storage.invalid'));
  delete noUrl.PlaySessionId;
  const unbound = await open(noUrl);
  await assert.rejects(unbound.h.audio.getAudioSource(unbound.item), { code: 'no-stream' });
});
