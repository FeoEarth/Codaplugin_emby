// SPDX-License-Identifier: AGPL-3.0-or-later
import { identifier, itemId, query } from './api.js';

function tier(codec, stream, bitrate) {
  if (['flac', 'alac', 'pcm_s16le', 'pcm_s24le'].includes(codec)) {
    return stream.BitDepth > 16 || stream.SampleRate > 48000 ? 'hires' : 'lossless';
  }
  return bitrate >= 256000 ? 'exhigh' : bitrate >= 160000 ? 'higher' : 'standard';
}

function candidate(source, song, s) {
  if (!identifier(source?.Id) || source.IsInfiniteStream || source.RequiresOpening ||
      source.RequiresClosing || source.ServerId && source.ServerId !== s.serverId) return null;
  const streams = Array.isArray(source.MediaStreams) ? source.MediaStreams : [];
  const audio = streams.filter(t => t.Type === 'Audio' && !t.IsExternal);
  if (streams.length && !audio.length) return null;
  const stream = audio.find(t => t.Index === source.DefaultAudioStreamIndex) ||
    audio.find(t => t.IsDefault) || audio[0] || {};
  const container = String(source.Container || '').toLowerCase().split(',')[0];
  const codec = String(stream.Codec || container).toLowerCase();
  const video = !!song.data?.video || streams.some(t => t.Type === 'Video' &&
    (!['mjpeg', 'png'].includes(t.Codec) || !['mp3', 'flac', 'm4a'].includes(container)));
  const durationMs = Math.round(source.RunTimeTicks / 10000) || song.durationMs;
  if (!Number.isSafeInteger(durationMs) || durationMs <= 0) return null;
  const base = { source, stream, container, codec, video, durationMs };
  // A static video response still contains the video bytes. Media3 reads its
  // audio track and can seek using the original container's sample table.
  const original = !video && ['flac', 'mp3'].includes(container) && codec === container;
  const compatible = video
    ? s.video !== 'audio' && ['mp4', 'm4v', 'mov', 'mkv', 'webm'].includes(container) &&
      ['aac', 'mp3', 'flac', 'opus', 'vorbis', 'alac'].includes(codec)
    : ['m4a', 'mp4', 'ogg', 'opus', 'wav'].includes(container) &&
      ['aac', 'alac', 'mp3', 'flac', 'vorbis', 'opus', 'pcm_s16le', 'pcm_s24le'].includes(codec);
  if ((original || compatible) && source.SupportsDirectStream !== false &&
      !source.IsRemote && (!source.Protocol || source.Protocol === 'File'))
    return { ...base, direct: true, rank: original ? 0 : 1 };
  if (source.SupportsTranscoding === false) return null;
  return { ...base, direct: false, rank: 2 };
}

async function selectSource(coda, s, get, song) {
  const id = itemId(coda, s, song, 't');
  const info = await get('/Items/' + id + '/PlaybackInfo', { UserId: s.uid });
  if (info.ErrorCode || !Array.isArray(info.MediaSources))
    throw coda.sources.error('unavailable', 'Emby 没有返回可播放的资源。');
  const choice = info.MediaSources.map(m => candidate(m, song, s)).filter(Boolean)
    .sort((a, b) => a.rank - b.rank)[0];
  if (!choice) throw coda.sources.error('unavailable', '无可用音轨或服务器不允许此播放方式。');

  const { source, stream, direct, video, durationMs } = choice;
  const format = direct ? choice.container : 'mp3';
  const bitrate = direct ? stream.BitRate || (!video && source.Bitrate) || undefined : 192000;
  const quality = tier(direct ? choice.codec : 'mp3', stream, bitrate);
  const title = direct ? (video ? '视频原声' : '原音') : 'Emby 转码';
  const metadata = { title, format, quality, durationMs, bitrate };
  if (direct && Number.isSafeInteger(source.Size) && source.Size > 0) metadata.size = source.Size;
  return { id, source, stream, direct, playSession: identifier(info.PlaySessionId), metadata };
}

export function playback(coda, use) {
  return {
    namesOwnTiers: true,
    // Android checks these even if a user has enabled generic plugin downloads.
    downloadAllowed: false,
    timeoutMs: 30000,
    qualityOptions(song) {
      return use(async (s, get) => {
        const { metadata: { title, format, quality } } = await selectSource(coda, s, get, song);
        return [{ title: title + ' · ' + format.toUpperCase(), quality }];
      });
    },
    getAudioSource(song) {
      return use(async (s, get) => {
        const { id, source, stream, direct, playSession, metadata } = await selectSource(coda, s, get, song);
        const params = {
          UserId: s.uid, DeviceId: s.deviceId, MediaSourceId: source.Id,
          PlaySessionId: playSession || coda.codec.hex.encode(coda.crypto.randomBytes(16)),
          Static: direct, EnableRedirection: false, EnableRemoteMedia: false
        };
        if (!direct) Object.assign(params, {
          AudioCodec: 'mp3', AudioBitRate: metadata.bitrate, MaxAudioChannels: 2, EnableAutoStreamCopy: false,
          AudioStreamIndex: Number.isInteger(stream.Index) && stream.Index >= 0 ? stream.Index : undefined
        });
        // AudioSource v1 exposes no arbitrary HTTP headers. This is the only
        // URL that carries api_key. Never put it in song.data, a log or a cover.
        const url = s.base + '/Audio/' + id + '/stream.' + metadata.format +
          query({ ...params, api_key: s.accessToken });
        return { url, ...metadata };
      });
    }
  };
}
