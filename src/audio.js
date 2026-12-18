// SPDX-License-Identifier: AGPL-3.0-or-later
import { identifier, isApple, itemId, query } from './api.js';
import { fileRate, playbackNode, rateLabel, useWindows, windowBits } from './transfer.js';

function tier(codec, stream, bitrate) {
  if (['flac', 'alac', 'pcm_s16le', 'pcm_s24le'].includes(codec)) {
    return stream.BitDepth > 16 || stream.SampleRate > 48000 ? 'hires' : 'lossless';
  }
  return bitrate >= 256000 ? 'exhigh' : bitrate >= 160000 ? 'higher' : 'standard';
}

const portable = ['aac', 'mp3', 'flac', 'opus', 'vorbis', 'alac'];
const codecOf = stream => String(stream?.Codec || '').toLowerCase();
const videoContainers = ['mp4', 'm4v', 'mov', 'mkv', 'webm', 'ts', 'mts', 'm2ts'];
const appleContainers = ['mp4', 'm4v', 'mov'];
const appleAudio = ['aac', 'alac', 'mp3'];

function candidate(source, song, s, id, playSession, apple) {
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
  // Coda on Apple probes the first embedded track. A later AAC track
  // cannot be selected by a v1 AudioSource on a static video stream.
  let stream = preferred;
  if (video && apple) stream = audio[0] || preferred;
  else if (video && !portable.includes(codecOf(preferred)))
    stream = audio.find(t => portable.includes(codecOf(t))) || preferred;
  const codec = codecOf(stream) || container;
  const durationMs = Math.round(source.RunTimeTicks / 10000) || song.durationMs;
  if (!Number.isSafeInteger(durationMs) || durationMs <= 0) return null;
  const base = { source, container, video, durationMs };
  // A static video response still contains the video bytes. Media3 reads its
  // audio track and can seek using the original container's sample table.
  const original = !video && ['flac', 'mp3'].includes(container) && codec === container;
  let compatible;
  if (video) {
    const playable = apple
      ? appleContainers.includes(container) && (!codecOf(stream) || appleAudio.includes(codec))
      : videoContainers.includes(container);
    compatible = s.video !== 'audio' && playable;
  } else {
    compatible = ['m4a', 'mp4', 'ogg', 'opus', 'wav'].includes(container) &&
      ['aac', 'alac', 'mp3', 'flac', 'vorbis', 'opus', 'pcm_s16le', 'pcm_s24le'].includes(codec);
    if (apple && container === 'aac' && codec === 'aac') compatible = true;
  }
  const local = !source.IsRemote && (!source.Protocol || source.Protocol === 'File');
  // The storage protocol may describe Emby's upstream. Never open its Path.
  // Remote storage requires an explicit grant on the authenticated server.
  const url = video && compatible ? originalVideoUrl(s, id, source, playSession, container) : undefined;
  if ((original || compatible) && source.SupportsDirectStream !== false &&
      (local || (url && source.SupportsDirectStream === true))) {
    if (apple) {
      const best = !video || (codec === 'aac' && !(stream.Channels > 2));
      return { ...base, stream, codec, url, direct: true, rank: original ? 0 : best ? 1 : 2 };
    }
    // Some servers disable all transcoding. Let capable devices try Dolby,
    // DTS and other native formats, after exhausting more portable versions.
    const nativeOnly = video && (!portable.includes(codec) || ['ts', 'mts', 'm2ts'].includes(container));
    if (!nativeOnly || source.SupportsTranscoding === false)
      return { ...base, stream, codec, url, direct: true,
        rank: original ? 0 : nativeOnly ? 3 : video && !portable.includes(codecOf(audio[0])) ? 2 : 1 };
  }
  if (source.SupportsTranscoding === false || (apple && s.audioTranscoding === 'denied')) return null;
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
  const match = /^\/?(?:emby\/)?(videos\/([\w-]+)\/(original|stream)(?:\.([a-z0-9]+))?)\?([^?]+)$/i.exec(relative);
  if (!match || match[2] !== id || (match[4] && match[4].toLowerCase() !== format)) return;
  const stream = match[3].toLowerCase() === 'stream';
  if (!stream && !match[4]) return;
  const expected = new Map([
    ['deviceid', s.deviceId], ['mediasourceid', String(source.Id)], ['playsessionid', playSession],
    ['api_key', s.accessToken], ['userid', s.uid], ['static', 'true']
  ]);
  const seen = new Set();
  for (const [name, value] of new URLSearchParams(match[5])) {
    const key = name.toLowerCase();
    if (seen.has(key) || expected.get(key) !== value) return;
    seen.add(key);
  }
  if (!seen.has('mediasourceid') || !seen.has('playsessionid') || (stream && !seen.has('static'))) return;
  const url = s.base + '/' + match[1] + '?' + match[5];
  if (seen.has('api_key')) return url;
  if (source.AddApiKeyToDirectStreamUrl === true) return url + '&api_key=' + encodeURIComponent(s.accessToken);
}

// Android PlaybackDuration.matches rejects another cut of the same film
// before opening its URL. Avoid picking that cut just because it is smaller.
function matchesDuration(expected, actual) {
  if (!(expected > 0)) return true;
  const tolerance = Math.min(Math.max(2000, Math.floor(expected / 33)),
    Math.max(125, Math.floor(expected / 15)), 5000);
  return Math.abs(expected - actual) <= tolerance;
}

const rateOf = choice => fileRate(choice.source, choice.durationMs) || Infinity;

function lighterVersion(choice) {
  if (rateOf(choice) > windowBits) return false;
  // A typical variable-size AAC sample table uses four bytes per 1024
  // samples. If even that table may exhaust the native probe, keep the
  // Matroska preference. This estimate never rejects the sole edition.
  if (choice.codec === 'aac' && ['mp4', 'm4v', 'mov'].includes(choice.container)) {
    const frequency = choice.stream.SampleRate > 0 ? choice.stream.SampleRate : 44100;
    return choice.durationMs / 1000 * frequency / 1024 * 4 <= 132 * 1024;
  }
  return true;
}

function versionOrder(a, b, android, apple, duration) {
  if ((android || apple) && a.video && b.video) {
    const match = Number(matchesDuration(duration, b.durationMs)) - Number(matchesDuration(duration, a.durationMs));
    if (match) return match;
  }
  if (a.rank !== b.rank || !a.video || !b.video) return a.rank - b.rank;
  if (android && a.direct && b.direct) {
    // A low-rate alternative can make direct playback possible when the
    // server has disabled transcoding. Avoid giving an equally compatible
    // 4K edition priority just because it happens to be in Matroska.
    const preferred = Number(lighterVersion(b)) - Number(lighterVersion(a));
    if (preferred) return preferred;
    // An MP4's sample tables may exceed Android's probe budget. Matroska
    // usually carries track metadata and duration in its opening elements.
    const compact = v => v.container === 'mkv' || v.container === 'webm';
    if (compact(a) !== compact(b)) return compact(a) ? -1 : 1;
  }
  return rateOf(a) === rateOf(b) ? 0 : rateOf(a) - rateOf(b);
}

async function selectSource(coda, s, get, song, id) {
  const start = Date.now();
  const info = await get('/Items/' + id + '/PlaybackInfo', { UserId: s.uid });
  const lookupMs = Math.max(0, Date.now() - start);
  if (info.ErrorCode) throw coda.sources.error('rejected', 'Emby 拒绝了播放请求，请检查账号权限。');
  if (!Array.isArray(info.MediaSources))
    throw coda.sources.error('invalid-response', 'Emby 没有返回媒体源列表。');
  const android = coda.device.platform === 'android';
  const apple = isApple(coda);
  const playSession = identifier(info.PlaySessionId);
  const choice = info.MediaSources.map(m => candidate(m, song, s, id, playSession, apple)).filter(Boolean)
    .sort((a, b) => versionOrder(a, b, android, apple, song.durationMs))[0];
  if (!choice && apple && song.data?.video && info.MediaSources.length &&
      (s.audioTranscoding === 'denied' || info.MediaSources.every(m => m?.SupportsTranscoding === false)))
    throw coda.sources.error('unsupported', s.video === 'audio'
      ? '服务器不允许音频转码。请取消「听视频时只传音频」，并选择首条音轨为 AAC 的 MP4。'
      : '未找到可直出的 Apple 兼容版本，服务器也不允许音频转码。请尝试首条音轨为 AAC 的 MP4。');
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
    if (s.videoRead === 'ranges' || (s.videoRead !== 'continuous' && useWindows(rateOf(choice), lookupMs)))
      metadata.boundedRanges = true;
  }
  const parts = [title, format.toUpperCase()];
  if (direct && video && android) {
    const tracks = Array.isArray(source.MediaStreams) ? source.MediaStreams : [];
    const first = codecOf(tracks.find(t => t.Type === 'Audio' && !t.IsExternal));
    if (portable.includes(first) || ['ac3', 'eac3', 'dts', 'truehd'].includes(first))
      parts.push('首轨 ' + first.toUpperCase());
    const rate = rateLabel(rateOf(choice));
    if (rate) parts.push('原片约 ' + rate);
    parts.push(metadata.boundedRanges ? '分段' : '连续');
  }
  const option = { title: parts.join(' · '), quality };
  return { id, source, stream, direct, video, url: choice.url, playSession, metadata, option };
}

// Some ticket services return 200 to HEAD but redirect the player's GET.
// Request one byte without following the hop. Use native routing on a miss.
async function locate(coda, s, probe, grant) {
  let response;
  try {
    response = await probe(grant);
  } catch (e) {
    if (['network', 'timeout'].includes(e.code)) return;
    throw e;
  }
  if (response.status === 429) throw coda.sources.error('rate-limited', '服务器繁忙，请稍后重试。');
  if (response.status === 401 || response.status === 403)
    throw coda.sources.error('forbidden', '服务器拒绝读取此媒体。');
  if ([301, 302, 307, 308].includes(response.status))
    return playbackNode(s.base, s.videoNode, grant, response.headers.get('location'));
}

export function playback(coda, use) {
  // The Android quality sheet may open while the current stream is still
  // buffering. Keep only the display strings after resolution. Every new
  // playback (including a retry) must obtain a fresh grant.
  const sessions = new WeakMap();
  function resolve(s, get, song, displayOnly = false) {
    const id = itemId(coda, s, song, 't');
    const key = [id, !!song.data?.video, song.durationMs].join(':');
    let session = sessions.get(s);
    if (!session) sessions.set(s, session = { pending: new Map(), labels: new Map() });
    const { pending, labels } = session;
    if (!song.refreshAudio) {
      if (pending.has(key)) return pending.get(key);
      const label = labels.get(key);
      if (displayOnly && label && Date.now() < label.until) return label;
    }
    labels.delete(key);
    const task = selectSource(coda, s, get, song, id).then(result => {
      if (pending.get(key) === task) {
        if (labels.size >= 24) labels.delete(labels.keys().next().value);
        labels.set(key, { until: Date.now() + 120000, option: result.option });
      }
      return result;
    }).finally(() => { if (pending.get(key) === task) pending.delete(key); });
    pending.set(key, task);
    return task;
  }
  return {
    namesOwnTiers: true,
    // Android checks these even if a user has enabled generic plugin downloads.
    downloadAllowed: false,
    timeoutMs: 30000,
    qualityOptions(song) {
      return use(async (s, get) => {
        const { option } = await resolve(s, get, song, true);
        return [{ ...option }];
      });
    },
    getAudioSource(song) {
      return use(async (s, get, probe) => {
        const choice = await resolve(s, get, song);
        const { id, source, stream, direct, video, url: grant, playSession, metadata } = choice;
        if (grant) {
          if (s.videoNode && !song.refreshAudio && coda.device.platform === 'android' &&
              grant.startsWith('https://') && grant.startsWith(s.base + '/play/video/')) {
            if (!choice.node) choice.node = locate(coda, s, probe, grant);
            const node = await choice.node;
            if (node) return { url: node, ...metadata, title: metadata.title + ' · 节点直达' };
          }
          return { url: grant, ...metadata };
        }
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
        const route = direct && video ? '/Videos/' : '/Audio/';
        const url = s.base + route + id + '/stream.' + metadata.format +
          query({ ...params, api_key: s.accessToken });
        return { url, ...metadata };
      });
    }
  };
}
