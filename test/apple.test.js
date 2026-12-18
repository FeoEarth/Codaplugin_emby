import test from 'node:test';
import assert from 'node:assert/strict';
import { authenticated, host, result, song, standard, trackInfo, user, video } from './host.js';

async function restored(handler, platform = 'ios', login = user) {
  const h = host(handler, [login], platform);
  const { credentials } = await h.auth.webLogin();
  await h.auth.restoreSession(credentials);
  return h;
}

for (const platform of ['ios', 'macos']) {
  test(platform + ' saving, validating and revoking another server never switches the active user', async () => {
    const h = host(url => {
      if (url.host === 'second.test' && url.pathname.endsWith('AuthenticateByName'))
        return { ...authenticated, AccessToken: 'other-token' };
      return standard(url);
    }, [user, { ...user, address: 'https://second.test' }], platform);
    const { credentials: first } = await h.auth.webLogin();
    await assert.rejects(h.search.searchSongs('track'), { code: 'auth-required' });
    await h.auth.restoreSession(first);
    const [item] = await h.library.getLikedSongs();
    const { credentials: other } = await h.auth.webLogin();
    assert.notEqual(first.userid, other.userid);
    assert.equal(await h.auth.validate(other), 'valid');
    assert.equal(h.requests.at(-1).init.headers['X-Emby-Token'], other.accessToken);
    assert.equal((await h.library.getLikedSongs())[0].id, item.id);
    await h.auth.revoke(other);
    assert.equal(h.requests.at(-1).url.host, 'second.test');
    const resolved = await h.audio.getAudioSource(item);
    assert.equal(new URL(resolved.url).searchParams.get('api_key'), first.accessToken);
    await h.auth.logout();
    await assert.rejects(h.audio.getAudioSource(item), { code: 'auth-required' });
    assert.equal(h.requests.filter(r => r.url.pathname.endsWith('Logout')).length, 1);
    await h.auth.revoke(first);
    assert.equal(h.requests.filter(r => r.url.pathname.endsWith('Logout')).length, 2);
    assert.equal(h.requests.at(-1).init.headers['X-Emby-Token'], first.accessToken);
  });

  test(platform + ' chooses an AAC-first MP4 over smaller MKV, DTS-first and heavier files', async () => {
    const h = await restored(url => {
      if (url.pathname.endsWith('/Items')) return result([video]);
      if (!url.pathname.endsWith('PlaybackInfo')) return standard(url);
      const src = (Id, Size, Container, Codec = 'aac') => ({ Id, Size, Container,
        SupportsTranscoding: false, DefaultAudioStreamIndex: 2,
        MediaStreams: [{ Type: 'Video', Codec: 'h264' }, { Type: 'Audio', Index: 1, Codec, BitRate: 128000 },
          { Type: 'Audio', Index: 2, Codec: 'aac', BitRate: 192000 }] });
      return { MediaSources: [src('mkv', 1000, 'mkv'), src('dts', 2000, 'mp4', 'dts'),
        src('big', 50000000, 'mp4'), src('light', 17000000, 'mp4')] };
    }, platform);
    const [item] = await h.library.getLikedSongs();
    const stream = await h.audio.getAudioSource(item);
    assert.equal(stream.format, 'mp4');
    assert.equal(stream.durationMs, 120000);
    assert.equal(stream.bitrate, 128000);
    assert.equal(stream.size, 17000000);
    assert.equal(stream.boundedRanges, undefined);
    const url = new URL(stream.url);
    assert.equal(url.pathname, '/proxy/emby/Videos/5/stream.mp4');
    assert.equal(url.searchParams.get('Static'), 'true');
    assert.equal(url.searchParams.get('MediaSourceId'), 'light');
  });
}

test('Apple saved-session checks verify server identity before using a token', async () => {
  const { credentials } = await host(standard, [user], 'macos').auth.webLogin();
  const h = host(() => ({ Id: 'new-server' }), [], 'ios');
  assert.equal(await h.auth.validate(credentials), 'invalid');
  await assert.rejects(h.auth.revoke(credentials), { code: 'server-mismatch' });
  assert.ok(h.requests.every(r => !r.init.headers['X-Emby-Token']));
});

test('Apple Connect refresh saves one replacement and the next restore reuses it', async () => {
  const { credentials } = await host(standard, [user], 'ios').auth.webLogin();
  const saved = { ...credentials, connectId: 'cloud', accessKey: 'server-key' };
  let exchanges = 0;
  const h = host((url, init) => {
    if (url.pathname.endsWith('/Users/001') && init.headers['X-Emby-Token'] === saved.accessToken) return 401;
    if (url.pathname.endsWith('/Connect/Exchange')) {
      exchanges++;
      return { LocalUserId: saved.uid, AccessToken: 'renewed' };
    }
    return standard(url);
  }, [], 'ios');
  assert.equal(await h.auth.validate(saved), 'unknown');
  assert.equal(exchanges, 0);
  await h.auth.restoreSession(saved);
  const [fresh, songs] = await Promise.all([h.auth.refreshSession(saved), h.library.getLikedSongs()]);
  assert.equal(fresh.credentials.accessToken, 'renewed');
  assert.equal(songs[0].id, saved.userid + '.t.4');
  await h.auth.restoreSession(fresh.credentials);
  assert.equal((await h.auth.refreshSession(fresh.credentials)).credentials, undefined);
  assert.equal(exchanges, 1);
  await h.auth.logout();
  await h.auth.revoke(fresh.credentials);
  assert.equal(h.requests.at(-1).init.headers['X-Emby-Token'], 'renewed');
});

test('Apple uses the audio endpoint for incompatible containers or explicit audio only', async () => {
  for (const [container, codec, audioOnly] of [
    ['mkv', 'aac', false], ['ts', 'aac', false], ['mp4', 'dts', false], ['mp4', 'aac', true]
  ]) {
    const h = await restored(url => {
      if (url.pathname.endsWith('/Items')) return result([video]);
      if (url.pathname.endsWith('PlaybackInfo')) return trackInfo(container, codec, { SupportsTranscoding: true });
      return standard(url);
    }, 'ios', { ...user, audioOnly });
    const stream = await h.audio.getAudioSource((await h.library.getLikedSongs())[0]);
    const url = new URL(stream.url);
    assert.equal(url.pathname, '/proxy/emby/Audio/5/stream.mp3');
    assert.equal(url.searchParams.get('Static'), 'false');
    assert.equal(url.searchParams.get('AudioStreamIndex'), '0');
    assert.equal(stream.size, undefined);
    assert.equal(stream.bitrate, 192000);
  }
});

test('Apple tries the authorized original when either account or source denies transcoding', async () => {
  for (const accountDenied of [true, false]) {
    const h = await restored(url => {
      if (url.pathname.endsWith('AuthenticateByName')) return { ...authenticated,
        User: { ...authenticated.User, Policy: { EnableAudioPlaybackTranscoding: !accountDenied } } };
      if (url.pathname.endsWith('/Items')) return result([video]);
      if (url.pathname.endsWith('PlaybackInfo')) return trackInfo('mkv', 'aac', { SupportsTranscoding: accountDenied });
      return standard(url);
    });
    const [item] = await h.library.getLikedSongs();
    const url = new URL((await h.audio.getAudioSource(item)).url);
    assert.equal(url.pathname, '/proxy/emby/Videos/5/stream.mkv');
    assert.equal(url.searchParams.get('Static'), 'true');
    assert.equal(url.searchParams.has('AudioCodec'), false);
    assert.equal(url.searchParams.get('MediaSourceId'), 'mediasource_4');
  }
});

const view = result([{ Id: 'movies', CollectionType: 'movies', Name: 'Cinema' }]);
test('Apple Explore fixed 50-item cursor skips no group when the server omits counts', async () => {
  const starts = [];
  const h = await restored(url => {
    if (url.pathname.endsWith('/Views')) return view;
    if (!url.pathname.endsWith('/Items')) return standard(url);
    const offset = Number(url.searchParams.get('StartIndex')), size = Number(url.searchParams.get('Limit'));
    starts.push(offset);
    return { Items: Array.from({ length: Math.min(size, 101 - offset) }, (_, i) => ({ ...video, Id: offset + i })) };
  });
  const explore = h['explore@1'];
  const shelf = (await explore.getShelves()).find(row => row.id.includes('.video.'));
  for (const offset of [0, 50, 100]) {
    const page = await explore.getSectionItems(shelf.id, offset, 50);
    assert.equal(page.hasMore, offset < 100);
    const detail = await h.catalog.getPlaylistDetail(page.items[0]);
    assert.equal(detail.songs[0].id.split('.').at(-1), String(offset));
    assert.equal(detail.songs.length, Math.min(50, 101 - offset));
    assert.equal(detail.playlist.subscribable, false);
    assert.equal(detail.isOwned, false);
  }
  assert.deepEqual(starts, [0, 0, 50, 100]);
});

test('Apple virtual library shortcuts stay bounded while real playlists keep order and repeats', async () => {
  const playlist = { Type: 'Playlist', Id: 'list1', Name: 'Repeat' };
  const h = await restored(url => {
    const p = url.searchParams;
    if (url.pathname.endsWith('/Views')) return view;
    if (url.pathname.endsWith('/Items/list1')) return playlist;
    if (url.pathname.endsWith('/Playlists/list1/Items')) {
      const rows = Number(p.get('StartIndex')) ? [song] : [song, video];
      return { Items: rows, TotalRecordCount: 3 };
    }
    if (url.pathname.endsWith('/Items')) {
      if (p.get('IncludeItemTypes') === 'Playlist') return result([playlist]);
      return { Items: Array.from({ length: Number(p.get('Limit')) }, (_, i) => ({ ...video, Id: i })),
        TotalRecordCount: 200000 };
    }
    return standard(url);
  }, 'macos');
  const lists = await h.library.getUserPlaylists();
  const movies = lists.find(x => x.id.includes('.video.'));
  const real = lists.find(x => x.id.includes('.list.'));
  assert.equal((await h.catalog.getPlaylistDetail(movies)).songs.length, 50);
  assert.equal(h.requests.filter(r => r.url.searchParams.get('ParentId') === 'movies').length, 1);
  const detail = await h.catalog.getPlaylistDetail(real);
  assert.equal(detail.playlist.subscribable, false);
  assert.deepEqual(Array.from(detail.songs, t => t.id.split('.').at(-1)), ['4', '5', '4']);
});

test('Apple Explore fills capped series pages before the fixed cursor advances', async () => {
  const h = await restored(url => {
    if (url.pathname.endsWith('/Views')) return view;
    if (!url.pathname.endsWith('/Items')) return standard(url);
    const offset = Number(url.searchParams.get('StartIndex'));
    const size = Math.min(17, 51 - offset, Number(url.searchParams.get('Limit')));
    return { Items: Array.from({ length: size }, (_, i) => ({ Id: offset + i, Type: 'Series', Name: 'Show' })),
      TotalRecordCount: 51 };
  });
  const explore = h['explore@1'];
  const shelf = (await explore.getShelves()).find(row => row.id.includes('.video.'));
  const first = await explore.getSectionItems(shelf.id, 0, 50);
  const last = await explore.getSectionItems(shelf.id, 50, 50);
  assert.equal(first.items.length, 50);
  assert.equal(first.hasMore, true);
  assert.equal(last.items[0].id, shelf.id.split('.')[0] + '.series.50');
  assert.equal(last.hasMore, false);
});
