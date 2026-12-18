// SPDX-License-Identifier: AGPL-3.0-or-later
// Apple and Android open whole playlists. Represent a library as independent
// lists, and let Explore page through their cards. Real Emby playlists retain
// their exact membership and order.
export const SECTION_SIZE = 50;
const kinds = 'music|video|mixed';
const MAX_INDEX = Math.floor(2147483647 / SECTION_SIZE);

export function sectionId(coda, item, validate) {
  const type = String(item?.id || '').split('.')[1];
  const part = /^(music|video|mixed)Page([1-9][0-9]{0,7})$/.exec(type);
  const parent = validate(item, part ? type : kinds);
  const index = part ? Number(part[2]) : 0;
  if (index > MAX_INDEX)
    throw coda.sources.error('invalid-argument', '媒体库分段无效。');
  return { parent, kind: part ? part[1] : type, index };
}

export function sectionShelves(views) {
  const titles = new Set();
  return views.map(({ id, title }) => {
    let name = title;
    for (let i = 2; titles.has(name); i++) name = title + ' (' + i + ')';
    titles.add(name);
    return { id, title: name };
  });
}

function sectionCard(view, index, count) {
  const start = index * SECTION_SIZE;
  const [scope, kind, parent] = view.id.split('.');
  return {
    ...view,
    id: index ? [scope, kind + 'Page' + index, parent].join('.') : view.id,
    title: view.title + ' · ' + (start + 1) + '–' + (start + count),
    subtitle: '第 ' + (index + 1) + ' 组', trackCount: count
  };
}

export async function sectionCards(db, key, offset, limit, apple) {
  const view = (await db.views()).find(row => row.id === key);
  if (!view || !Number.isSafeInteger(offset) || offset < 0 || offset > MAX_INDEX)
    throw db.invalidSection();
  const total = await db.count(view);
  if (total === 'series') return db.shows(view, offset, limit);
  if (total == null) {
    // A server that omits counts can still be browsed one block at a time.
    // Swift ignores 'before' and advances by 'limit' even for a single
    // card. Android follows the explicit cursor.
    const index = apple ? Math.floor(offset / limit) : offset;
    const block = await db.block(view, index);
    const items = block.items.length ? [sectionCard(view, index, block.items.length)] : [];
    return { items, hasMore: block.hasMore, before: String(index + items.length) };
  }
  const pages = Math.ceil(total / SECTION_SIZE);
  const items = [];
  for (let i = offset; i < Math.min(offset + limit, pages); i++)
    items.push(sectionCard(view, i, Math.min(SECTION_SIZE, total - i * SECTION_SIZE)));
  return { items, total: pages, hasMore: offset + items.length < pages };
}

// Store mapped metadata briefly, never playback grants. The owner object is
// replaced for every login and restore, even for the same account.
export function recentReads() {
  const sessions = new WeakMap();
  return (owner, key, load, ttl = 30000) => {
    let entries = sessions.get(owner);
    if (!entries) sessions.set(owner, entries = new Map());
    const previous = entries.get(key);
    if (previous && Date.now() < previous.until) return previous.value;
    if (!load) return;
    entries.delete(key);
    if (entries.size >= 24) entries.delete(entries.keys().next().value);
    const entry = { until: Infinity };
    entry.value = Promise.resolve().then(load).then(value => {
      // Full favorite collections can be very large. Share their outstanding
      // read without retaining thousands of mapped items in QuickJS.
      if (Array.isArray(value) && value.length > 500 && entries.get(key) === entry)
        entries.delete(key);
      else entry.until = Date.now() + ttl;
      return value;
    }, error => {
      if (entries.get(key) === entry) entries.delete(key);
      throw error;
    });
    entries.set(key, entry);
    return entry.value;
  };
}
