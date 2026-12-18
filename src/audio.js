// SPDX-License-Identifier: AGPL-3.0-or-later
import { identifier, itemId, query } from './api.js';

function tier(codec, stream, bitrate) {
  if (['flac', 'alac', 'pcm_s16le', 'pcm_s24le'].includes(codec)) {
    return stream.BitDepth > 16 || stream.SampleRate > 48000 ? 'hires' : 'lossless';
  }
  return bitrate >= 256000 ? 'exhigh' : bitrate >= 160000 ? 'higher' : 'standard';
}

const portable = ['aac', 'mp3', 'flac', 'opus', 'vorbis', 'alac'];
const codecOf = stream => String(stream?.Codec || '').toLowerCase();
const videoContainers = ['mp4', 'm4v', 'mov', 'mkv', 'webm', 'ts', 'mts', 'm2ts'];

function candidate(source, song, s, id, playSession) {
  if (!identifier(source?.Id) || source.IsInfiniteStream || source.RequiresOpening ||
      source.RequiresClosing || source.ServerId && source.ServerId !== s.serverId ||
      source.ItemId != null && identifier(source.ItemId) !== id) return null;
  const streams = Array.isArray(source.MediaStreams) ? source.MediaStreams : [];
  const audio = streams.filter(t => t.Type === 'Audio' && !t.IsExternal);
  if (streams.length && !audio.length) return null;
  const preferred = audio.find(t => t.Index === source.DefaultAudioStreamIndex) ||
    audio.find(t => t.IsDefault) || audio[0] || {};
  const container = String(source.Container || '').toLowerCase().split(',')[0];
  const video = !!song.data?.video || streams.some(t => t.Type === 'Video' &&
    (!['mjpeg', 'png'].includes(t.Codec) || !['mp3', 'flac', 'm4a'].includes(container)));
  // Direct streams contain all tracks. A default E-AC-3 track does not rule out
  // AAC in the same file. The native player ultimately selects its own track.
  const stream = video && !portable.includes(codecOf(preferred))
    ? audio.find(t => portable.includes(codecOf(t))) || preferred : preferred;
  const codec = codecOf(stream) || container;
  const durationMs = Math.round(source.RunTimeTicks / 10000) || song.durationMs;
  if (!Number.isSafeInteger(durationMs) || durationMs <= 0) return null;
  const base = { source, container, video, durationMs };
  // A static video response still contains the video bytes. Media3 reads its
  // audio track and can seek using the original container's sample table.
  const original = !video && ['flac', 'mp3'].includes(container) && codec === container;
  const compatible = video
    ? s.video !== 'audio' && videoContainers.includes(container)
    : ['m4a', 'mp4', 'ogg', 'opus', 'wav'].includes(container) &&
      ['aac', 'alac', 'mp3', 'flac', 'vorbis', 'opus', 'pcm_s16le', 'pcm_s24le'].includes(codec);
  const local = !source.IsRemote && (!source.Protocol || source.Protocol === 'File');
  // The storage protocol may describe Emby's upstream. Never open its Path.
  // Remote storage requires an explicit grant on the authenticated server.
  const url = video && compatible ? originalVideoUrl(s, id, source, playSession, container) : undefined;
  if ((original || compatible) && source.SupportsDirectStream !== false &&
      (local || (url && source.SupportsDirectStream === true))) {
    // Some servers disable all transcoding. Let capable devices try Dolby,
    // DTS and other native formats, after exhausting more portable versions.
    const nativeOnly = video && (!portable.includes(codec) || ['ts', 'mts', 'm2ts'].includes(container));
    if (!nativeOnly || source.SupportsTranscoding === false)
      return { ...base, stream, codec, url, direct: true,
        rank: original ? 0 : nativeOnly ? 3 : video && !portable.includes(codecOf(audio[0])) ? 2 : 1 };
  }
  if (source.SupportsTranscoding === false) return null;
  return { ...base, stream: preferred, direct: false, rank: 4 };
}

// Only accept known video routes on the configured API base. Preserve the
// reverse proxy prefix, never a server-provided authority or storage path.
function originalVideoUrl(s, id, source, playSession, format) {
  const value = source.DirectStreamUrl;
  if (!playSession || typeof value !== 'string' || value.length > 8192 || /[\\#\s\x00-\x1f\x7f]/.test(value)) return;
  const relative = value.startsWith(s.base + '/') ? value.slice(s.base.length) : value;
  // Some compatible servers issue an opaque playback ticket. It has no
  // item/session fields in the URL, so require the binding on the source
  // itself. Rebuild the path on this login's API base. Never follow a
  // returned storage path, host or arbitrary parameters in the plugin.
  const ticket = /^\/(?:emby\/)?play\/video\/([a-zA-Z0-9_-]{1,160})\?api_key=([^&?]+)$/.exec(relative);
  if (ticket && identifier(source.ItemId) === id && source.SupportsDirectStream === true) {
    if (new URLSearchParams('api_key=' + ticket[2]).get('api_key') !== s.accessToken) return;
    return s.base + '/play/video/' + ticket[1] + query({ api_key: s.accessToken });
  }
  const match = /^\/?(?:emby\/)?(videos\/([\w-]+)\/original\.([a-z0-9]+))\?([^?]+)$/i.exec(relative);
  if (!match || match[2] !== id || match[3].toLowerCase() !== format) return;
  const expected = new Map([
    ['deviceid', s.deviceId], ['mediasourceid', String(source.Id)], ['playsessionid', playSession],
    ['api_key', s.accessToken], ['userid', s.uid], ['static', 'true']
  ]);
  const seen = new Set();
  for (const [name, value] of new URLSearchParams(match[4])) {
    const key = name.toLowerCase();
    if (seen.has(key) || expected.get(key) !== value) return;
    seen.add(key);
  }
  if (!seen.has('mediasourceid') || !seen.has('playsessionid')) return;
  const url = s.base + '/' + match[1] + '?' + match[4];
  if (seen.has('api_key')) return url;
  if (source.AddApiKeyToDirectStreamUrl === true) return url + '&api_key=' + encodeURIComponent(s.accessToken);
}

// Keep only outstanding requests. Repeated native probes must be able to
// acquire a new grant after rejection, even if the old URL still looks valid.
function playbackInfo(pending, s, get, id, refresh) {
  let calls = pending.get(s);
  if (!calls) pending.set(s, calls = new Map());
  if (!refresh && calls.has(id)) return calls.get(id);
  const request = get('/Items/' + id + '/PlaybackInfo', { UserId: s.uid })
    .finally(() => { if (calls.get(id) === request) calls.delete(id); });
  calls.set(id, request);
  return request;
}

// Android PlaybackDuration.matches rejects another cut of the same film
// before opening its URL. Avoid picking that cut just because it is smaller.
function matchesDuration(expected, actual) {
  if (!(expected > 0)) return true;
  const tolerance = Math.min(Math.max(2000, Math.floor(expected / 33)),
    Math.max(125, Math.floor(expected / 15)), 5000);
  return Math.abs(expected - actual) <= tolerance;
}

function versionOrder(a, b, android, duration) {
  if (android && a.video && b.video) {
    const match = Number(matchesDuration(duration, b.durationMs)) - Number(matchesDuration(duration, a.durationMs));
    if (match) return match;
  }
  if (a.rank !== b.rank || !a.video || !b.video) return a.rank - b.rank;
  if (android && a.direct && b.direct) {
    // An MP4's sample tables may exceed Android's probe budget. Matroska
    // usually carries track metadata and duration in its opening elements.
    const compact = v => v.container === 'mkv' || v.container === 'webm';
    if (compact(a) !== compact(b)) return compact(a) ? -1 : 1;
  }
  // An original video carries the entire picture. For otherwise equivalent
  // editions prefer the smaller transfer, preserving server order on ties.
  const bytes = m => m.source.Size > 0 ? m.source.Size : Number.MAX_SAFE_INTEGER;
  return bytes(a) - bytes(b);
}

async function selectSource(coda, pending, s, get, song) {
  const id = itemId(coda, s, song, 't');
  const info = await playbackInfo(pending, s, get, id, song.refreshAudio === true);
  if (info.ErrorCode) throw coda.sources.error('rejected', 'Emby 拒绝了播放请求，请检查账号权限。');
  if (!Array.isArray(info.MediaSources))
    throw coda.sources.error('invalid-response', 'Emby 没有返回媒体源列表。');
  const android = coda.device.platform === 'android';
  const playSession = identifier(info.PlaySessionId);
  const choice = info.MediaSources.map(m => candidate(m, song, s, id, playSession)).filter(Boolean)
    .sort((a, b) => versionOrder(a, b, android, song.durationMs))[0];
  if (!choice && s.video === 'audio' && song.data?.video && info.MediaSources.length &&
      info.MediaSources.every(m => m?.SupportsTranscoding === false))
    throw coda.sources.error('unsupported', '服务器不允许转码，请重新登录并取消「听视频时只传音频」。');
  if (!choice) throw coda.sources.error('no-stream', '无可用音轨或服务器不允许此播放方式。');

  const { source, stream, direct, video, durationMs } = choice;
  const format = direct ? choice.container : 'mp3';
  const bitrate = direct ? stream.BitRate || (!video && source.Bitrate) || undefined : 192000;
  const quality = tier(direct ? choice.codec : 'mp3', stream, bitrate);
  const title = direct ? (video ? '视频原声' : '原音') : 'Emby 转码';
  const metadata = { title, format, quality, durationMs, bitrate };
  if (direct && Number.isSafeInteger(source.Size) && source.Size > 0) metadata.size = source.Size;
  // Android couples the 100 KiB probe to successive 256 KiB GETs. If a
  // window covers less than one second, prefer Media3's normal continuous
  // reads. Use the whole container's rate, never just the audio track's.
  if (video && metadata.size && android && s.base.startsWith('https://')) {
    const lowRate = metadata.size / durationMs * 1000 <= 256 * 1024;
    if (s.videoRead === 'ranges' || (s.videoRead !== 'continuous' && lowRate))
      metadata.boundedRanges = true;
  }
  return { id, source, stream, direct, video, url: choice.url, playSession, metadata };
}

export function playback(coda, use) {
  const pending = new WeakMap();
  return {
    namesOwnTiers: true,
    // Android checks these even if a user has enabled generic plugin downloads.
    downloadAllowed: false,
    timeoutMs: 30000,
    qualityOptions(song) {
      return use(async (s, get) => {
        const { metadata, direct, video, source } = await selectSource(coda, pending, s, get, song);
        const parts = [metadata.title, metadata.format.toUpperCase()];
        if (direct && video && coda.device.platform === 'android') {
          const tracks = Array.isArray(source.MediaStreams) ? source.MediaStreams : [];
          const first = codecOf(tracks.find(t => t.Type === 'Audio' && !t.IsExternal));
          if (portable.includes(first) || ['ac3', 'eac3', 'dts', 'truehd'].includes(first))
            parts.push('首轨 ' + first.toUpperCase());
          parts.push(metadata.boundedRanges ? '分段' : '连续');
        }
        return [{ title: parts.join(' · '), quality: metadata.quality }];
      });
    },
    getAudioSource(song) {
      return use(async (s, get) => {
        const { id, source, stream, direct, url: grant, playSession, metadata } = await selectSource(coda, pending, s, get, song);
        if (grant) return { url: grant, ...metadata };
        const params = {
          UserId: s.uid, DeviceId: s.deviceId, MediaSourceId: source.Id,
          PlaySessionId: playSession || coda.codec.hex.encode(coda.crypto.randomBytes(16)),
          Static: direct, EnableRedirection: false, EnableRemoteMedia: false
        };
        if (!direct) Object.assign(params, {
          AudioCodec: 'mp3', AudioBitRate: metadata.bitrate, MaxAudioChannels: 2, EnableAutoStreamCopy: false,
          AudioStreamIndex: Number.isInteger(stream.Index) && stream.Index >= 0 ? stream.Index : undefined
        });
        // AudioSource v1 exposes no arbitrary HTTP headers. Never put a
        // playback URL with api_key in song.data, a log or a cover.
        const url = s.base + '/Audio/' + id + '/stream.' + metadata.format +
          query({ ...params, api_key: s.accessToken });
        return { url, ...metadata };
      });
    }
  };
}
