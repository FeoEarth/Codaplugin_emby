// SPDX-License-Identifier: AGPL-3.0-or-later
import { identifier, query } from './api.js';

// The container is only a hint. Emby's static /stream also works without an
// extension. Never derive a URL or a file extension from a storage Path.
const aliases = new Map([
  ['matroska', 'mkv'], ['mpegts', 'ts'], ['mpeg-ts', 'ts'], ['mpeg2ts', 'ts'],
  ['quicktime', 'mov'], ['video/x-matroska', 'mkv'],
  ['video/mp4', 'mp4'], ['video/webm', 'webm'], ['video/mp2t', 'ts']
]);
const extensions = new Set(['mp4', 'm4v', 'mov', 'mkv', 'webm', 'ts', 'mts', 'm2ts',
  'avi', 'mpg', 'mpeg', 'vob', 'wmv', 'asf', 'flv', 'f4v', 'ogv', '3gp', '3g2', 'mxf', 'divx']);

function containers(value) {
  if (typeof value !== 'string') return [];
  return value.toLowerCase().split(',', 10).map(part => {
    const name = part.trim().replace(/^\./, '');
    return aliases.get(name) || name;
  }).filter(name => extensions.has(name));
}

// Source IDs are query values, unlike item IDs which become URL path segments.
export function videoSourceId(value) {
  return identifier(value) || (typeof value === 'string' && /^[a-z0-9_-][a-z0-9._:~-]{0,255}$/i.test(value)
    ? value : '');
}

function relativeRoute(base, value) {
  if (typeof value !== 'string' || value.length > 8192 || /[\\#\s\x00-\x1f\x7f]/.test(value)) return '';
  if (value.startsWith(base + '/')) return value.slice(base.length);
  // A reverse proxy can prepend the full API path to a root-relative URL.
  if (value.startsWith('/') && !value.startsWith('//')) {
    const prefix = new URL(base).pathname.replace(/\/+$/, '');
    if (prefix && value.startsWith(prefix + '/')) return value.slice(prefix.length);
  }
  return value;
}

function originalGrant(s, id, source, playSession, formats, bound) {
  const relative = relativeRoute(s.base, source.DirectStreamUrl);
  // Opaque tickets carry no item identity in the route. Require the item,
  // direct permission and this login's token on the original response.
  const ticket = /^\/(?:emby\/)?play\/video\/([a-zA-Z0-9_-]{1,160})\?api_key=([^&?]+)$/.exec(relative);
  if (ticket && bound) {
    if (new URLSearchParams('api_key=' + ticket[2]).get('api_key') !== s.accessToken) return;
    return { url: s.base + '/play/video/' + ticket[1] + query({ api_key: s.accessToken }) };
  }

  const match = /^\/?(?:emby\/)?(videos\/([\w-]+)\/(original|stream)(?:\.([a-z0-9]+))?)\?([^?]+)$/i.exec(relative);
  if (!match || match[2] !== id) return;
  const stream = match[3].toLowerCase() === 'stream';
  const extension = match[4]?.toLowerCase();
  if (!stream && !extension) return;
  if (extension && (!extensions.has(extension) || formats.length && !formats.includes(extension))) return;
  const sourceId = videoSourceId(source.Id);
  const expected = new Map([
    ['deviceid', s.deviceId], ['mediasourceid', sourceId], ['playsessionid', playSession],
    ['api_key', s.accessToken], ['userid', s.uid], ['static', 'true'], ['starttimeticks', '0']
  ]);
  const seen = new Set();
  for (const [name, value] of new URLSearchParams(match[5])) {
    const key = name.toLowerCase();
    if (seen.has(key) || !value) return;
    if (key === 'tag') {
      if (!identifier(value)) return;
    } else if (expected.get(key) !== (key === 'static' ? value.toLowerCase() : value)) return;
    seen.add(key);
  }
  if (stream && !seen.has('static')) return;
  if (!bound && (!seen.has('mediasourceid') ||
      (!seen.has('playsessionid') && source.SupportsDirectStream !== true))) return;
  if (!seen.has('api_key') && source.AddApiKeyToDirectStreamUrl !== true &&
      !(source.AddApiKeyToDirectStreamUrl == null && bound)) return;
  let url = s.base + '/' + match[1] + '?' + match[5];
  if (!seen.has('mediasourceid') && sourceId) url += '&MediaSourceId=' + encodeURIComponent(sourceId);
  if (!seen.has('playsessionid') && playSession) url += '&PlaySessionId=' + encodeURIComponent(playSession);
  if (!seen.has('api_key')) url += '&api_key=' + encodeURIComponent(s.accessToken);
  return { url, extension };
}

// Return only a server-authorized route. A missing URL on a remote item is
// distinct from a supplied URL that conflicts with this item or session.
export function videoRoute(s, id, source, playSession) {
  if (s.video === 'audio' || source.SupportsDirectStream === false) return;
  const formats = containers(source.Container);
  const bound = identifier(source.ItemId) === id && source.SupportsDirectStream === true;
  const grant = originalGrant(s, id, source, playSession, formats, bound);
  const remote = source.IsRemote || (source.Protocol && String(source.Protocol).toLowerCase() !== 'file');
  if (remote) {
    if (source.SupportsDirectStream !== true) return;
    // With no URL, an explicit grant on the current item or a source in
    // this playback session can use the authenticated server's /Videos API.
    const sessionSource = playSession && videoSourceId(source.Id);
    if (!grant && (source.DirectStreamUrl || (!bound && !sessionSource))) return;
  }
  return { url: grant?.url, container: grant?.extension || formats[0] };
}

// Sort known tracks before incomplete metadata. An unsupported Apple
// container is a last resort after another edition's MP3 conversion.
export const deviceDependent = 4;
export const conversionRank = 5;
const lastResort = 6;

export function videoRank(apple, container, codec, first, channels, portable) {
  if (apple) {
    if (!['mp4', 'mov', 'm4v'].includes(container)) return lastResort;
    if (codec === 'aac' && !(channels > 2)) return 1;
    if (['aac', 'alac', 'mp3'].includes(codec)) return 2;
    return codec ? lastResort : 3;
  }
  if (!['mp4', 'mov', 'm4v', 'mkv', 'webm'].includes(container) || !codec) return 3;
  if (!portable.includes(codec)) return deviceDependent;
  return portable.includes(first) ? 1 : 2;
}
