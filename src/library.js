// SPDX-License-Identifier: AGPL-3.0-or-later
import { identifier, isApple, itemKey, itemId, label, query } from './api.js';
import { SECTION_SIZE, recentReads, sectionCards, sectionId, sectionShelves } from './sections.js';
import { fileRate, rateLabel } from './transfer.js';

const FIELDS = 'ChildCount,Overview,DateCreated';
const MUSIC = { IncludeItemTypes: 'Audio' };
const VIDEO = { IsFolder: false, MediaTypes: 'Video' };
const TRACKS = { IsFolder: false, MediaTypes: 'Audio,Video' };
const ALBUMS = { IncludeItemTypes: 'MusicAlbum' };
const PLAYLISTS = { IncludeItemTypes: 'Playlist' };
const NEW = { SortBy: 'DateCreated,SortName', SortOrder: 'Descending' };
const ORDER = { SortBy: 'ParentIndexNumber,IndexNumber,SortName' };
const EPISODES = { ...ORDER, IncludeItemTypes: 'Episode' };
const PAGE_SIZE = 200;
const READ_ONLY = { isOwned: false, isSubscribed: true, subscribable: false };
const LIGHT = { EnableUserData: false, EnableImageTypes: 'Primary', ImageTypeLimit: 1 };
const SHELVES = [{ id: 'views', title: '媒体库' }, { id: 'lists', title: '歌单' },
  { id: 'favorites', title: '收藏的歌单' }];

function cover(s, row) {
  const own = row.ImageTags?.Primary;
  const id = identifier(own ? row.Id : row.AlbumId);
  const tag = identifier(own || row.AlbumPrimaryImageTag);
  // Artwork URLs can be stored in the library. Never attach a bearer token.
  if (id && tag) return s.base + '/Items/' + id + '/Images/Primary' +
    query({ MaxWidth: 600, Tag: tag, codaScope: s.userid });
}

function credits(s, row) {
  const artists = row.ArtistItems?.length ? row.ArtistItems : row.AlbumArtists;
  if (Array.isArray(artists) && artists.length) return artists.map(artist => ({
    name: label(artist.Name),
    id: identifier(artist.Id) ? itemKey(s, 'artist', artist.Id) : undefined
  })).filter(artist => artist.name);
  const names = Array.isArray(row.Artists) ? row.Artists : [row.AlbumArtist];
  return names.map(label).filter(Boolean).map(name => ({ name }));
}

function song(s, row) {
  if (row.IsFolder || ['Series', 'Season', 'Folder', 'BoxSet', 'Playlist', 'MusicAlbum', 'MusicArtist'].includes(row.Type))
    return null;
  const video = row.MediaType === 'Video' || ['Video', 'Movie', 'Episode', 'MusicVideo', 'Trailer'].includes(row.Type);
  if (!video && row.MediaType !== 'Audio' && row.Type !== 'Audio') return null;
  const artists = credits(s, row);
  const title = label(row.Name);
  const series = label(row.SeriesName);
  const album = label(row.Album);
  const ms = Math.round(Number(row.RunTimeTicks) / 10000);
  const rate = video && s.video !== 'audio' && rateLabel(fileRate(row, ms));
  return {
    id: itemKey(s, 't', row.Id),
    title: (video ? '【视频】' : '') + (title || '未命名') + (rate ? ' · 原片约 ' + rate : ''),
    artists: artists.length ? artists : [{ name: series || (video ? 'Emby 视频' : '未知歌手') }],
    album: album ? { name: album, id: !video && identifier(row.AlbumId) ?
      itemKey(s, 'album', row.AlbumId) : undefined } : series || undefined,
    durationMs: ms > 0 && Number.isSafeInteger(ms) ? ms : undefined,
    coverUrl: cover(s, row),
    data: { video }
  };
}

function album(s, row) {
  if (row.Type && row.Type !== 'MusicAlbum') return null;
  const date = Date.parse(row.PremiereDate || '');
  return {
    id: itemKey(s, 'album', row.Id), title: label(row.Name),
    artists: credits(s, row), coverUrl: cover(s, row), trackCount: row.ChildCount,
    description: label(row.Overview), releaseDate: Number.isFinite(date) ? date : undefined
  };
}

function artist(s, row) {
  if (row.Type && !['MusicArtist', 'Artist'].includes(row.Type)) return null;
  return {
    id: itemKey(s, 'artist', row.Id), name: label(row.Name), coverUrl: cover(s, row),
    description: label(row.Overview), songCount: row.SongCount, albumCount: row.AlbumCount
  };
}

function playlist(s, row) {
  if (row.Type && row.Type !== 'Playlist') return null;
  return {
    id: itemKey(s, 'list', row.Id), title: label(row.Name), trackCount: row.ChildCount,
    coverUrl: cover(s, row), description: label(row.Overview), ...READ_ONLY
  };
}

function series(s, row) {
  if (row.Type !== 'Series') return null;
  return { id: itemKey(s, 'series', row.Id), title: '剧集 · ' + label(row.Name), coverUrl: cover(s, row),
    ...READ_ONLY, trackCount: row.RecursiveItemCount };
}

// Some servers return Series folders even with IsFolder=false and
// MediaTypes=Video. Only real episodes may enter the playback queue.
const libraryEntry = (s, row) => series(s, row) || song(s, row);
const searchList = (s, row) => series(s, row) || playlist(s, row);
const isSeries = item => item.id.includes('.series.');

// Synthetic lists only carry IDs. Requests derive their parents and filters here,
// never from a URL, an Emby file path or arbitrary opaque data in a saved queue.
function libraryViews(s, views, grouped) {
  const lists = [];
  for (const view of views) {
    const type = view.CollectionType?.toLowerCase();
    if (!identifier(view.Id) || ['playlists', 'boxsets', 'photos', 'livetv', 'books'].includes(type)) continue;
    const kind = type === 'music' ? 'music' :
      ['movies', 'tvshows', 'musicvideos', 'homevideos', 'videos'].includes(type) ? 'video' : 'mixed';
    lists.push({
      id: itemKey(s, kind, view.Id),
      title: (kind === 'video' ? '听视频 · ' : kind === 'music' ? '音乐库 · ' : '媒体库 · ') + label(view.Name),
      coverUrl: cover(s, view), ...READ_ONLY
    });
  }
  if (!lists.some(x => x.id.includes('.music.')))
    lists.unshift({ id: itemKey(s, 'music', 'all'), title: '全部音乐', ...READ_ONLY });
  if (!lists.some(x => x.id.includes('.video.')))
    lists.push({ id: itemKey(s, 'video', 'all'), title: '听视频', ...READ_ONLY });
  if (grouped) for (const list of lists)
    list.subtitle = '最近 ' + SECTION_SIZE + ' 项 · 更多分段见探索';
  return lists;
}

function limitOf(limit) {
  return Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, PAGE_SIZE) : PAGE_SIZE;
}

export function library(coda, use) {
  const android = coda.device.platform === 'android';
  const apple = isApple(coda);
  // Apple asks for a whole playlist at once, Android drains every page.
  // Keep synthetic library lists bounded on both hosts.
  const grouped = android || apple;
  // Some video-only servers expose MusicArtist via user items but omit /Artists.
  // Remember a successful fallback for this login only.
  const userArtists = new WeakSet();
  const readRecent = recentReads();

  // All endpoints run as the selected ordinary user. Album/artist and playlist
  // details have different pagination contracts in Android's v1 adapter.
  function client(s, get) {
    const user = '/Users/' + s.uid;
    const path = user + '/Items';
    const fail = () => { throw coda.sources.error('invalid-response', 'Emby 返回的列表或条目标识无效。'); };
    const id = (item, type) => itemId(coda, s, item, type);
    const memo = (key, load, ttl) => readRecent(s, key, load, ttl);

    async function page(map, filters, limit, offset = 0, endpoint = path) {
      const size = limitOf(limit);
      const start = Number.isSafeInteger(offset) && offset > 0 ? offset : 0;
      const inPlaylist = endpoint.startsWith('/Playlists/');
      const params = {
        ...(inPlaylist ? {} : { Recursive: true, SortBy: 'SortName', SortOrder: 'Ascending' }),
        ...(endpoint === path ? {} : { UserId: s.uid }),
        Fields: map === song || map === libraryEntry
          ? (filters.IncludeItemTypes === 'Audio' || s.video === 'audio' ? 'DateCreated' : 'DateCreated,Size')
          : map === series ? 'ChildCount,DateCreated' : FIELDS, ...LIGHT,
        ...(filters.IsFavorite ? { EnableUserData: true } : {}),
        ...filters, StartIndex: start, Limit: size
      };
      let data;
      if (endpoint === '/Artists') {
        if (!userArtists.has(s)) {
          try {
            data = await get(endpoint, params);
          } catch (error) {
            if (error.code !== 'not-found') throw error;
          }
        }
        if (!data) {
          data = await get(path, { ...params, IncludeItemTypes: 'MusicArtist' });
          if (Array.isArray(data.Items)) userArtists.add(s);
        }
      } else data = await get(endpoint, params);
      if (!Array.isArray(data.Items)) fail();
      const rows = data.Items;
      const total = Number.isSafeInteger(data.TotalRecordCount) && data.TotalRecordCount >= 0 ?
        data.TotalRecordCount : undefined;
      const end = start + rows.length;
      const items = [];
      for (const row of rows) {
        if (!identifier(row?.Id) || (row.ServerId && row.ServerId !== s.serverId)) fail();
        if (filters.IsFavorite && row.UserData?.IsFavorite === false) continue;
        if (filters.IncludeItemTypes === 'Audio' && map !== artist && row.Type !== 'Audio' && row.MediaType !== 'Audio') continue;
        if (filters.IncludeItemTypes === 'Episode' && row.Type && row.Type !== 'Episode') continue;
        const item = map(s, row);
        if (item) items.push(item);
      }
      // A compatibility server may ignore type filters and report the size of
      // its whole library. Never drain those unrelated pages as an account list.
      if (rows.length && !items.length && !inPlaylist)
        return { items, total: 0, hasMore: false, nextOffset: end };
      return { items, total, hasMore: !!rows.length && (total == null ? rows.length >= size : end < total),
        nextOffset: end };
    }

    async function all(map, filters, endpoint) {
      const items = [];
      let offset = 0;
      let previous;
      // Some servers cap Limit. Always advance by the actual number of Emby rows.
      for (let n = 0; n < 500; n++) {
        const batch = await page(map, filters, PAGE_SIZE, offset, endpoint);
        // Some adapters ignore StartIndex. Account lists contain unique IDs,
        // but real playlists can legitimately repeat the same sequence.
        if (!endpoint?.startsWith('/Playlists/')) {
          const current = batch.items.map(item => item.id).join(',');
          if (current === previous) return items;
          previous = current;
        }
        items.push(...batch.items);
        if (!batch.hasMore) return items;
        offset = batch.nextOffset;
      }
      throw coda.sources.error('unavailable', '列表过大，请缩小搜索范围。');
    }

    async function detail(item, kind, map) {
      const id = itemId(coda, s, item, kind);
      const row = await get(path + '/' + id);
      if (identifier(row.Id) !== id || row.ServerId && row.ServerId !== s.serverId) fail();
      return map(s, row);
    }

    async function collection(filters, endpoint, limit, offset = 0) {
      if (!android) return { songs: await all(song, filters, endpoint) };
      const { items, hasMore, total } = await page(song, filters, limit, offset, endpoint);
      return { songs: items, hasMore, total, offset };
    }

    function viewRows() {
      return memo('views', async () => {
        const result = await get(user + '/Views');
        if (!Array.isArray(result.Items)) fail();
        return result.Items.map(({ Id, Name, CollectionType, ImageTags }) => ({ Id, Name, CollectionType, ImageTags }));
      }, 90000);
    }

    const views = async () => libraryViews(s, await viewRows(), grouped);
    const section = item => sectionId(coda, item, id);
    const invalidSection = () => coda.sources.error('invalid-argument', '请刷新当前账号的媒体库。');
    const sectionFilters = ({ kind, parent }) => ({
      ...(kind === 'music' ? MUSIC : kind === 'video' ? VIDEO : TRACKS),
      ...NEW, ParentId: parent === 'all' ? undefined : parent
    });

    function count(item) {
      const part = section(item);
      return memo('count:' + part.kind + ':' + part.parent, async () => {
        const result = await page(libraryEntry, sectionFilters(part), 1);
        if (!result.items.length) return 0;
        if (isSeries(result.items[0])) return 'series';
        return result.total >= result.items.length ? result.total : undefined;
      }, 90000);
    }

    async function shelf(map, filters, limit, offset) {
      const first = await page(map, filters, limit, offset);
      if (!apple) return first;
      // Swift always advances by the requested size. Account for servers
      // that impose a smaller limit and return a total.
      const end = offset + limitOf(limit);
      let batch = first;
      while (batch.hasMore && batch.nextOffset < end) {
        batch = await page(map, filters, end - batch.nextOffset, batch.nextOffset);
        first.items.push(...batch.items);
      }
      return { ...first, hasMore: batch.hasMore, nextOffset: batch.nextOffset };
    }

    function shows(item, offset, limit) {
      const { parent } = section(item);
      return memo('shows:' + parent + ':' + offset + ':' + limit, () =>
        shelf(series, { IncludeItemTypes: 'Series', ...NEW,
          ParentId: parent === 'all' ? undefined : parent }, limit, offset));
    }

    function block(item, index) {
      const part = section(item);
      const key = part.kind + ':' + part.parent;
      const start = (index ?? part.index) * SECTION_SIZE;
      return memo('block:' + key + ':' + start, async () => {
        const filters = sectionFilters(part);
        const items = [];
        let offset = start, hasMore;
        do {
          const remaining = start + SECTION_SIZE - offset;
          const batch = await page(libraryEntry, filters, remaining, offset);
          if (!items.length && batch.items.length && batch.items.every(isSeries)) {
            memo('count:' + key, () => 'series', 90000);
            // A library shortcut can only display songs. Preview the most
            // recently added series here. Explore lists every series by name.
            const first = batch.items[0];
            const episodes = await page(song, { ...EPISODES, ParentId: id(first, 'series') }, remaining);
            return { items: episodes.items, title: first.title, hasMore: false };
          }
          if (batch.total > 0) memo('count:' + key, () => batch.total, 90000);
          items.push(...batch.items.slice(0, remaining).filter(row => !isSeries(row)));
          offset = batch.nextOffset;
          hasMore = batch.hasMore;
        } while (hasMore && offset < start + SECTION_SIZE);
        return { items, hasMore };
      });
    }

    return { page, all, detail, collection, viewRows, views, id, count, block, shows, shelf, invalidSection, memo };
  }

  const read = fn => (...args) => use((s, get) => fn(client(s, get), ...args));
  const search = (map, filters, endpoint) => read((db, text, limit, offset) =>
    db.page(map, { ...filters, SearchTerm: text.trim() }, limit, offset, endpoint));

  // Android keeps the cached contents of omitted home slots. One slow server
  // query must not invalidate the other slots, or be mistaken for an empty list.
  async function optional(operation) {
    try { return await operation; } catch (error) {
      if (!['timeout', 'network', 'not-found', 'unavailable', 'invalid-response'].includes(error.code)) throw error;
    }
  }

  async function home(s, get) {
    const db = client(s, (path, values) => get(path, values, 5500));
    const recent = (filters, limit = 12) => optional(db.page(song, {
      ...filters, ...NEW, EnableTotalRecordCount: false
    }, limit).then(page => page.items));
    const music = recent(MUSIC);
    const views = await optional(db.viewRows());
    const playlists = views && libraryViews(s, views, grouped);
    // Avoid a recursive sort of every episode on large servers. Sample one
    // movie and one TV library. All libraries remain available in playlists.
    const parents = ['movies', 'tvshows', 'musicvideos', 'homevideos', 'videos']
      .map(type => views?.find(v => v.CollectionType?.toLowerCase() === type && identifier(v.Id))?.Id)
      .filter(Boolean).slice(0, 2);
    const [trending, ...batches] = await Promise.all([music, ...(parents.length
      ? parents.map(ParentId => recent({ ...VIDEO, ParentId }, 12 / parents.length))
      : [recent(VIDEO)])]);
    if (trending?.length === 0 && views?.length && !views.some(v => v.CollectionType === 'music'))
      db.memo('no-music', () => true);
    const videos = batches.some(Boolean) ? batches.filter(Boolean).flat() : undefined;
    return { trending, videos, playlists };
  }

  return {
    'search@1': {
      searchSongs: search(song, TRACKS),
      searchAlbums: search(album, ALBUMS),
      searchArtists: search(artist, MUSIC, '/Artists'),
      searchPlaylists: search(searchList, PLAYLISTS)
    },
    'songs@1': {
      getSongs: read(async (db, songs) => {
        const ids = [...new Set(songs.map(item => db.id(item, 't')))];
        const found = new Map();
        for (let i = 0; i < ids.length; i += 80) {
          const rows = await db.all(song, { ...TRACKS, Ids: ids.slice(i, i + 80).join(',') });
          for (const row of rows) found.set(row.id, row);
        }
        return songs.map(x => found.get(x.id)).filter(Boolean);
      })
    },
    'library@1': {
      playlistSectionTitle: '媒体库与歌单',
      likedSongsAlwaysAvailable: true,
      getUserPlaylists: read(async db => {
        const [views, lists] = await Promise.all([db.views(), db.memo('lists', () => db.all(playlist, PLAYLISTS))]);
        return [...views, ...lists];
      }),
      getLikedSongs: read(db => db.memo('liked', () => db.all(song, { ...TRACKS, IsFavorite: true }))),
      getUserAlbums: read(db => db.memo('albums', () => db.all(album, { ...ALBUMS, IsFavorite: true }))),
      getFollowedArtists: read(db => db.memo('artists', () =>
        db.all(artist, { ...MUSIC, IsFavorite: true }, '/Artists')))
    },
    'catalog@1': {
      getPlaylistDetail: read(async (db, item, limit, offset) => {
        if (String(item?.id || '').split('.')[1] === 'series') {
          const parent = db.id(item, 'series');
          const tracks = await db.memo('episodes:' + parent + ':' + limitOf(limit) + ':' + (offset || 0),
            () => db.collection({ ...EPISODES, ParentId: parent }, undefined, limit, offset));
          return { playlist: { id: item.id, title: item.title, ...READ_ONLY }, ...tracks, ...READ_ONLY };
        }
        if (grouped && String(item?.id || '').split('.')[1] !== 'list') {
          const { items, title } = await db.block(item);
          const card = { id: item.id, title: title || item.title, ...READ_ONLY, trackCount: items.length };
          return { playlist: card, songs: items, total: items.length, offset: 0, hasMore: false, ...READ_ONLY };
        }
        const id = db.id(item, 'list|music|video|mixed');
        const kind = item.id.split('.')[1];
        if (kind === 'list') {
          const [info, tracks] = await Promise.all([
            offset > 0 ? { id: item.id } : db.memo('card:' + id, () => db.detail(item, 'list', playlist)),
            db.memo('tracks:' + id + ':' + limitOf(limit) + ':' + (offset || 0),
              () => db.collection({}, '/Playlists/' + id + '/Items', limit, offset))
          ]);
          return { playlist: info, ...tracks, ...READ_ONLY };
        }
        const filters = kind === 'music' ? MUSIC : kind === 'video' ? VIDEO : TRACKS;
        const tracks = await db.collection({ ...filters, ...NEW, ParentId: id === 'all' ? undefined : id },
          undefined, limit, offset);
        return { playlist: { id: item.id, title: item.title, ...READ_ONLY }, ...tracks, ...READ_ONLY };
      }),
      getAlbumDetail: read(async (db, item, limit, offset) => {
        const filters = { ...MUSIC, ...ORDER, ParentId: db.id(item, 'album') };
        const [info, tracks] = await Promise.all([
          offset > 0 ? { id: item.id } : db.detail(item, 'album', album),
          db.collection(filters, undefined, limit, offset)
        ]);
        return { album: info, ...tracks };
      }),
      getArtistDetail: read(async (db, item) => {
        const id = db.id(item, 'artist');
        const [info, tracks] = await Promise.all([
          db.detail(item, 'artist', artist), db.page(song, { ...MUSIC, ArtistIds: id }, 50)
        ]);
        return { artist: info, songs: tracks.items };
      }),
      getArtistTracks: read((db, item, limit, offset) =>
        db.page(song, { ...MUSIC, ArtistIds: db.id(item, 'artist') }, limit, offset)),
      getArtistAlbums: read((db, item, limit, offset) =>
        db.page(album, { ...ALBUMS, ArtistIds: db.id(item, 'artist') }, limit, offset))
    },
    'coda.browse@1': {
      getNewAlbums: read(async (db, limit, offset) => await db.memo('no-music') ? [] :
        (await db.page(album, { ...ALBUMS, ...NEW }, limit, offset)).items),
      getTopArtists: read(async (db, limit) => await db.memo('no-music') ? [] :
        (await db.page(artist, MUSIC, limit, 0, '/Artists')).items),
      getCategoryPlaylists: read((db, category, order, limit, offset) =>
        db.page(playlist, PLAYLISTS, limit, offset))
    },
    'explore@1': {
      shelves: SHELVES,
      getShelves: read(async db => grouped ? [...SHELVES, ...sectionShelves(await db.views())] : SHELVES),
      getSectionItems: read(async (db, key, offset = 0, limit) => {
        if (grouped && !SHELVES.some(shelf => shelf.id === key))
          return sectionCards(db, key, offset, limitOf(limit), apple);
        if (key === 'lists' || key === 'favorites') {
          const lists = await db.memo('lists');
          if (lists && (key === 'lists' || !lists.length)) {
            const end = offset + limitOf(limit);
            return { items: lists.slice(offset, end), total: lists.length, hasMore: end < lists.length };
          }
        }
        if (key === 'favorites') return db.shelf(playlist, { ...PLAYLISTS, IsFavorite: true }, limit, offset);
        if (key !== 'views') return db.shelf(playlist, PLAYLISTS, limit, offset);
        const views = await db.views();
        const end = offset + limitOf(limit);
        return { items: views.slice(offset, end), total: views.length, hasMore: end < views.length };
      })
    },
    'coda.home@1': {
      modules: ['trending', 'videos', 'albums', 'artists', 'playlists'],
      blocks: [
        { slot: 'trending', title: '最近添加的音乐', layout: 'songs', requiresLogin: true },
        { slot: 'videos', title: '听视频', layout: 'songs', requiresLogin: true },
        { slot: 'playlists', title: '媒体库', layout: 'playlists', requiresLogin: true }
      ],
      getHomeFeed: () => use(home)
    }
  };
}
