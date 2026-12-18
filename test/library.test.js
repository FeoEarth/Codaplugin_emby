import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { archive, files, manifest, hash, host, song, video, result, standard, trackInfo } from './host.js';

test('published archive, declared capabilities and subscriptions agree', () => {
  const h = host();
  assert.deepEqual(Object.keys(files).sort(), ['index.js', 'login.js', 'plugin.json']);
  assert.deepEqual(Object.keys(h.registered.capabilities).sort(), [...manifest.sources[0].requires].sort());
  assert.deepEqual(manifest.permissions, ['net', 'ui.web']);
  assert.deepEqual(manifest.hosts, ['*']);
  assert.equal(manifest.android.interactiveLogin, true);
  assert.ok(!h['mutations@1'] && !h['reports@1'] && !h['coda.cloud@1']);
  assert.equal(h.audio.downloadAllowed, false);
  const update = JSON.parse(readFileSync('update.json'));
  const [entry] = JSON.parse(readFileSync('index.json')).plugins;
  assert.equal(entry.id, manifest.id);
  assert.equal(update.version, manifest.version);
  assert.equal(update.sha256, hash(archive));
  assert.deepEqual({ version: entry.version, url: entry.url, sha256: entry.sha256 }, update);
  assert.ok(update.url.endsWith('/v' + manifest.version + '/emby.codaplugin'));
});

const album = { Id: '3', Type: 'MusicAlbum', Name: 'Album', ChildCount: 2, AlbumArtists: song.ArtistItems };
const artist = { Id: '2', Type: 'MusicArtist', Name: 'Singer' };
const playlist = { Id: '6', Name: 'Playlist', Type: 'Playlist', ChildCount: 3 };
function catalog(url) {
  const p = url.pathname;
  const q = url.searchParams;
  if (p.endsWith('/Views')) return result([{ Id: '7', CollectionType: 'music', Name: 'Music' },
    { Id: '8', CollectionType: 'tvshows', Name: 'TV' }, { Id: '9', CollectionType: 'playlists', Name: 'Lists' }]);
  if (p.endsWith('/Artists') || q.get('IncludeItemTypes') === 'MusicArtist') return result([artist]);
  if (p.endsWith('/Items/2')) return artist;
  if (p.endsWith('/Items/3')) return album;
  if (p.endsWith('/Items/6')) return playlist;
  if (p.endsWith('/Playlists/6/Items')) {
    const start = Number(q.get('StartIndex'));
    return { Items: [video, song, video].slice(start, start + 2), TotalRecordCount: 3 };
  }
  if (p.endsWith('/Items')) {
    if (q.get('IncludeItemTypes') === 'MusicAlbum') return result([album]);
    if (q.get('IncludeItemTypes') === 'Playlist') return result([playlist]);
    if (q.get('IncludeItemTypes') === 'Audio') return result([song]);
    if (q.get('MediaTypes') === 'Video') return result([video]);
    return result([song, video]);
  }
  return standard(url);
}

test('search returns native songs and videos, escaped keyword, IDs, artists, covers and duration', async () => {
  const h = host(catalog);
  await h.auth.webLogin();
  const text = 'A+B & C/# 测试';
  const page = await h.search.searchSongs(text, 20, 45);
  const request = h.requests.at(-1);
  assert.equal(request.url.searchParams.get('SearchTerm'), text);
  assert.equal(request.url.searchParams.get('StartIndex'), '45');
  assert.equal(request.url.searchParams.get('Limit'), '20');
  assert.equal(request.url.searchParams.get('MediaTypes'), 'Audio,Video');
  const [a, v] = page.items;
  assert.equal(a.title, song.Name);
  assert.equal(a.durationMs, 122000);
  assert.match(a.coverUrl, /\/proxy\/emby\/Items\/3\/Images\/Primary/);
  assert.equal(a.artists[0].name, 'Singer');
  assert.equal(v.data.video, true);
  assert.match(v.title, /视频/);
  assert.equal(v.durationMs, 120000);
  assert.doesNotMatch(JSON.stringify(page), /api_key|sample\+token|AccessToken|listener-password/);
  const batch = await h['songs@1'].getSongs([v, a, v]);
  assert.deepEqual(Array.from(batch, x => x.id), [v.id, a.id, v.id]);
});

test('album, artist, library views, home and favorites use the selected user', async () => {
  const h = host(catalog);
  await h.auth.webLogin();
  const home = await h['coda.home@1'].getHomeFeed();
  assert.equal(home.trending[0].data.video, false);
  assert.equal(home.videos[0].data.video, true);
  const views = await h['explore@1'].getSectionItems('views', 0, 10);
  assert.equal(views.items.length, 2);
  const detail = await h.catalog.getPlaylistDetail(views.items[1]);
  assert.equal(detail.songs[0].data.video, true);
  assert.equal(h.requests.at(-1).url.searchParams.get('ParentId'), '8');
  const [a] = await h.library.getUserAlbums();
  const [r] = await h.library.getFollowedArtists();
  const likes = await h.library.getLikedSongs();
  assert.equal(likes[0].album.id, a.id);
  assert.equal(likes[0].artists[0].id, r.id);
  assert.equal(h.requests.slice(-3).every(x => x.url.searchParams.get('IsFavorite') === 'true'), true);
  assert.equal((await h['coda.browse@1'].getTopArtists(5))[0].id, r.id);
  assert.equal((await h['coda.browse@1'].getNewAlbums(5, 0))[0].id, a.id);
  assert.equal((await h.catalog.getAlbumDetail(a)).songs[0].id, likes[0].id);
  assert.equal((await h.catalog.getArtistDetail(r)).artist.id, r.id);
  assert.equal((await h.catalog.getArtistAlbums(r, 20, 0)).items[0].id, a.id);
  assert.equal((await h.catalog.getArtistTracks(r, 50, 0)).items[0].id, likes[0].id);
  for (const { url, init } of h.requests.slice(2)) {
    assert.ok(url.pathname.includes('/Users/001/') || url.searchParams.get('UserId') === '001');
    assert.ok(!init.method || init.method === 'GET');
    assert.equal(init.headers['X-Emby-Token'], 'sample+token=');
    assert.equal(url.searchParams.has('api_key'), false);
  }
});

test('Android follows explicit playlist pages, keeps ordering and repeated items', async () => {
  const h = host(catalog);
  await h.auth.webLogin();
  const lists = await h.library.getUserPlaylists();
  assert.equal(lists.length, 3);
  const first = await h.catalog.getPlaylistDetail(lists[2]);
  assert.ok(first.hasMore);
  assert.equal(first.total, 3);
  assert.equal(first.isOwned, false);
  assert.equal(first.songs.length, 2);
  const last = await h.catalog.getPlaylistDetail(lists[2], 2, 2);
  assert.equal(last.hasMore, false);
  assert.equal(last.offset, 2);
  assert.equal(last.songs[0].id, first.songs[0].id);
  const calls = h.requests.filter(x => x.url.pathname.endsWith('/Playlists/6/Items'));
  assert.ok(calls.every(x => !x.url.searchParams.has('SortBy')));
  assert.equal(calls[1].url.searchParams.get('StartIndex'), '2');
});

test('other v1 hosts get the complete playlist in one response', async () => {
  const h = host(catalog, undefined, 'windows');
  await h.auth.webLogin();
  const list = (await h.search.searchPlaylists('Play', 20, 0)).items[0];
  const { songs } = await h.catalog.getPlaylistDetail(list);
  assert.equal(songs.length, 3);
  assert.equal(songs[0].id, songs[2].id);
});

test('malformed responses cannot silently replace a good library with an empty one', async () => {
  const h = host(url => url.pathname.endsWith('/Items') ? { Error: 'bad' } : standard(url));
  await h.auth.webLogin();
  await assert.rejects(h.library.getLikedSongs(), { code: 'invalid-response' });
});

async function resolveAudio(info, options = {}) {
  const h = host(url => url.pathname.endsWith('/PlaybackInfo') ? info : catalog(url));
  const { credentials } = await h.auth.webLogin();
  if (options.audioOnly) await h.auth.restoreSession({ ...credentials, video: 'audio' });
  const track = (await h.library.getLikedSongs())[options.video ? 1 : 0];
  const audio = await h.audio.getAudioSource(track, 'standard');
  return { url: new URL(audio.url), audio };
}

test('prefers static FLAC/MP3, passes the real MediaSourceId, never trusts third-party playback URLs', async () => {
  for (const codec of ['mp3', 'flac']) {
    const info = trackInfo(codec, codec, { Path: '/secret', DirectStreamUrl: 'https://hostile.test/file' });
    info.MediaSources.unshift(trackInfo('asf', 'wmav2').MediaSources[0]);
    const { audio, url } = await resolveAudio(info);
    assert.equal(url.origin, 'https://music.test:8920');
    assert.equal(url.pathname, '/proxy/emby/Audio/4/stream.' + codec);
    assert.equal(url.searchParams.get('Static'), 'true');
    assert.equal(url.searchParams.get('MediaSourceId'), 'mediasource_4');
    assert.equal(url.searchParams.get('PlaySessionId'), 'play123');
    assert.equal(url.searchParams.get('api_key'), 'sample+token=');
    assert.equal(url.searchParams.get('EnableRedirection'), 'false');
    assert.equal(audio.quality, codec === 'flac' ? 'lossless' : 'higher');
    assert.equal(audio.size, 9000000);
    assert.equal(audio.durationMs, 122000);
    assert.doesNotMatch(JSON.stringify(audio), /hostile|secret/);
  }
});

const videoInfo = trackInfo('mp4', 'aac', { DefaultAudioStreamIndex: 2,
  MediaStreams: [{ Type: 'Video', Codec: 'h264', Index: 0 }, { Type: 'Audio', Codec: 'aac', Index: 1 },
    { Type: 'Audio', Codec: 'aac', Index: 2, BitRate: 256000 }] });

test('video auto mode preserves native seeking, audio-only mode requests the server-selected audio track', async () => {
  const direct = await resolveAudio(videoInfo, { video: true });
  assert.equal(direct.url.pathname, '/proxy/emby/Audio/5/stream.mp4');
  assert.equal(direct.audio.bitrate, 256000);
  assert.equal(direct.url.searchParams.get('Static'), 'true');
  const { url, audio } = await resolveAudio(videoInfo, { video: true, audioOnly: true });
  assert.equal(url.pathname, '/proxy/emby/Audio/5/stream.mp3');
  assert.equal(url.searchParams.get('Static'), 'false');
  assert.equal(url.searchParams.get('AudioStreamIndex'), '2');
  assert.equal(url.searchParams.get('AudioCodec'), 'mp3');
  assert.equal(audio.size, undefined);
  assert.equal(audio.format, 'mp3');
});

test('no fabricated direct rights, audio streams, open-ended live streams or invalid IDs', async () => {
  for (const source of [{ SupportsDirectStream: false, SupportsTranscoding: false },
    { MediaStreams: [{ Type: 'Video', Codec: 'h264' }] }, { IsInfiniteStream: true }, { Id: '' },
    { RequiresOpening: true }, { ServerId: 'other' }]) {
    await assert.rejects(resolveAudio(trackInfo('mp3', 'mp3', source)), { code: 'unavailable' });
  }
  await assert.rejects(resolveAudio({ ErrorCode: 'NotAllowed' }), { code: 'unavailable' });
});

test('quality lookup exposes only the selected tier and never generates a stream URL', async () => {
  const h = host();
  await h.auth.webLogin();
  const [track] = await h.library.getLikedSongs();
  const [choice] = await h.audio.qualityOptions(track);
  assert.equal(choice.quality, 'lossless');
  assert.match(choice.title, /FLAC/);
  assert.equal(choice.url, undefined);
});

test('a favorites shelf reads user playlist favorites without enabling changes', async () => {
  const h = host(catalog);
  await h.auth.webLogin();
  const page = await h['explore@1'].getSectionItems('favorites', 0, 50);
  assert.equal(page.items[0].isOwned, false);
  const q = h.requests.at(-1).url.searchParams;
  assert.equal(q.get('IncludeItemTypes'), 'Playlist');
  assert.equal(q.get('IsFavorite'), 'true');
});

test('long lists page by server counts, including repeated tracks, without refetching the playlist card', async () => {
  const h = host(url => {
    if (url.pathname.endsWith('/Items/6')) return { ...playlist, ChildCount: 1203 };
    if (!url.pathname.endsWith('/Playlists/6/Items')) return catalog(url);
    const start = Number(url.searchParams.get('StartIndex'));
    const size = Math.min(1203 - start, Number(url.searchParams.get('Limit')), 127);
    return { Items: Array.from({ length: size }, (_, i) => ({ ...song, Id: String(Math.floor((start + i) / 2)) })),
      TotalRecordCount: 1203 };
  });
  await h.auth.webLogin();
  const list = (await h.library.getUserPlaylists()).at(-1);
  let p = await h.catalog.getPlaylistDetail(list);
  const ids = [];
  while (true) {
    ids.push(...p.songs.map(x => x.id));
    if (!p.hasMore) break;
    p = await h.catalog.getPlaylistDetail(list, p.songs.length, ids.length);
  }
  assert.equal(ids.length, 1203);
  assert.equal(new Set(ids).size, 602);
  assert.equal(h.requests.filter(x => x.url.pathname.endsWith('/Items/6')).length, 1);
});
