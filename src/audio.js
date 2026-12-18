// SPDX-License-Identifier: AGPL-3.0-or-later
import { identifier, isApple, itemId, query } from './api.js';
import { conversionRank, deviceDependent, videoRank, videoRoute, videoSourceId } from './video.js';
import { fileRate, playbackNode, rateLabel, useWindows, windowBits } from './transfer.js';

function tier(codec, stream, bitrate) {
  if (['flac', 'alac', 'pcm_s16le', 'pcm_s24le'].includes(codec)) {
    return stream.BitDepth > 16 || stream.SampleRate > 48000 ? 'hires' : 'lossless';
  }
  return bitrate >= 256000 ? 'exhigh' : bitrate >= 160000 ? 'higher' : 'standard';
}

const portable = ['aac', 'mp3', 'flac', 'opus', 'vorbis', 'alac'];
const codecOf = stream => String(stream?.Codec || '').trim().toLowerCase();
const isAudio = stream => String(stream?.Type).toLowerCase() === 'audio' && !stream.IsExternal;
const positive = value => Number.isSafeInteger(value) && value > 0 ? value : undefined;
const durationOf = row => positive(Math.round(row?.RunTimeTicks / 10000));

function candidate(source, song, s, id, playSession, apple, single) {
  if (!source || source.IsInfiniteStream || source.RequiresOpening || source.RequiresClosing ||
      source.ServerId && source.ServerId !== s.serverId ||
      source.ItemId != null && identifier(source.ItemId) !== id) return null;
  const streams = Array.isArray(source.MediaStreams) ? source.MediaStreams : [];
  const audio = streams.filter(isAudio);
  const container = String(source.Container || '').toLowerCase().split(',')[0].trim();
  const knownVideo = !!song.data?.video || source.MediaType === 'Video';
  if (!knownVideo && streams.length && !audio.length) return null;
  const video = knownVideo ||
    streams.some(t => String(t?.Type).toLowerCase() === 'video' &&
      (!['mjpeg', 'png'].includes(codecOf(t)) || !['mp3', 'flac', 'm4a'].includes(container)));
  const durationMs = durationOf(source) || positive(song.durationMs);
  const preferred = audio.find(t => t.Index === source.DefaultAudioStreamIndex) ||
    audio.find(t => t.IsDefault) || audio[0] || {};
  const base = { source, container, video, durationMs };
  const canConvert = source.SupportsTranscoding !== false && s.audioTranscoding !== 'denied';
  if (video) {
    // Only a single, bound version may use Emby's default MediaSourceId.
    // Never substitute the item ID for a missing source ID.
    if (!videoSourceId(source.Id) && !(single && (source.Id == null || source.Id === '') &&
        identifier(source.ItemId) === id && source.SupportsDirectStream === true)) return null;
    const route = videoRoute(s, id, source, playSession);
    if (route) {
      // The Apple host probes the first embedded track. Other hosts may
      // select a portable alternative in the same container.
      const stream = apple ? audio[0] || preferred : portable.includes(codecOf(preferred))
        ? preferred : audio.find(t => portable.includes(codecOf(t))) || preferred;
      const codec = codecOf(stream);
      const rank = videoRank(apple, route.container, codec, codecOf(audio[0]), stream.Channels, portable);
      // Only prefer conversion for a known compatibility risk when the
      // server actually advertises it. Otherwise let the player inspect it.
      if (rank < deviceDependent || !canConvert || source.SupportsTranscoding !== true)
        return { ...base, ...route, stream, codec, direct: true, rank };
    }
  } else {
    if (!identifier(source.Id) || !durationMs) return null;
    const codec = codecOf(preferred) || container;
    const original = ['flac', 'mp3'].includes(container) && codec === container;
    const compatible = (['m4a', 'mp4', 'ogg', 'opus', 'wav'].includes(container) &&
      [...portable, 'pcm_s16le', 'pcm_s24le'].includes(codec)) ||
      (apple && container === 'aac' && codec === 'aac');
    if ((original || compatible) && source.SupportsDirectStream !== false &&
        !source.IsRemote && (!source.Protocol || source.Protocol === 'File'))
      return { ...base, stream: preferred, codec, direct: true, rank: original ? 0 : 1 };
  }
  return canConvert ? { ...base, stream: preferred, direct: false, rank: conversionRank } : null;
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

async function playbackInfo(s, call, song, id) {
  const path = '/Items/' + id + '/PlaybackInfo';
  const params = { UserId: s.uid };
  // Some compatible servers expose only the POST form of the same read.
  // Do not retry a denied, rate-limited, timed-out or rejected request.
  try {
    const data = await call(path, params);
    if (!song.data?.video || data.ErrorCode || data.MediaSources?.length ||
        data.ServerId && data.ServerId !== s.serverId ||
        data.ItemId != null && identifier(data.ItemId) !== id) return data;
  } catch (error) {
    if (!song.data?.video || !['not-found', 'method-not-allowed'].includes(error.code)) throw error;
  }
  return call(path, params, 6000, {
    UserId: s.uid, AutoOpenLiveStream: false, EnableDirectPlay: s.video !== 'audio',
    EnableDirectStream: s.video !== 'audio', EnableTranscoding: s.audioTranscoding !== 'denied'
  });
}

async function lookupDuration(coda, s, call, id, source) {
  // Android normally needs a duration to verify a complete track. Only read
  // the item's details when neither the list nor PlaybackInfo had one.
  let row;
  try {
    row = await call('/Users/' + s.uid + '/Items/' + id, { Fields: 'MediaSources' }, 3500);
  } catch (error) {
    if (['not-found', 'timeout', 'unavailable', 'invalid-response', 'network'].includes(error.code)) return;
    throw error;
  }
  if (identifier(row.Id) !== id || row.ServerId && row.ServerId !== s.serverId)
    throw coda.sources.error('invalid-response', '视频详情与当前条目不符。');
  const sources = Array.isArray(row.MediaSources) ? row.MediaSources : [];
  const version = sources.find(m => m && videoSourceId(m.Id) && String(m.Id) === String(source.Id) &&
    (!m.ServerId || m.ServerId === s.serverId) && (m.ItemId == null || identifier(m.ItemId) === id));
  return durationOf(version) || durationOf(row);
}

async function selectSource(coda, s, call, song, id) {
  const start = Date.now();
  const info = await playbackInfo(s, call, song, id);
  const lookupMs = Math.max(0, Date.now() - start);
  if (info.ErrorCode) throw coda.sources.error('rejected', 'Emby 拒绝了播放请求，请检查账号权限。');
  if (info.ServerId && info.ServerId !== s.serverId || info.ItemId != null && identifier(info.ItemId) !== id)
    throw coda.sources.error('invalid-response', '播放信息与当前服务器或条目不符。');
  if (!Array.isArray(info.MediaSources))
    throw coda.sources.error('invalid-response', 'Emby 没有返回媒体源列表。');
  const android = coda.device.platform === 'android';
  const apple = isApple(coda);
  const playSession = identifier(info.PlaySessionId);
  const single = info.MediaSources.length === 1;
  const choice = info.MediaSources.map(m => candidate(m, song, s, id, playSession, apple, single)).filter(Boolean)
    .sort((a, b) => versionOrder(a, b, android, apple, song.durationMs))[0];
  if (!choice && s.video === 'audio' && song.data?.video && info.MediaSources.length &&
      (s.audioTranscoding === 'denied' || info.MediaSources.every(m => m?.SupportsTranscoding === false)))
    throw coda.sources.error('unsupported', '服务器不允许转码，请重新登录并取消「听视频时只传音频」。');
  if (!choice) throw coda.sources.error('no-stream', '无可用音轨或服务器不允许此播放方式。');

  if (choice.video && !choice.durationMs)
    choice.durationMs = durationOf(info) || await lookupDuration(coda, s, call, id, choice.source);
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
  const parts = [title, format ? format.toUpperCase() : '自动识别'];
  if (direct && video && android) {
    const tracks = Array.isArray(source.MediaStreams) ? source.MediaStreams : [];
    const first = codecOf(tracks.find(isAudio));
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
        const url = s.base + route + id + '/stream' + (metadata.format ? '.' + metadata.format : '') +
          query({ ...params, api_key: s.accessToken });
        return { url, ...metadata };
      });
    }
  };
}
