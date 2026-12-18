// SPDX-License-Identifier: AGPL-3.0-or-later
// Loopback fixture only. Emulates the byte windows of the Android reader,
// not Media3's decoder, network stack or buffer scheduling.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { host, standard, result, video, trackInfo } from './host.js';
import { seek } from './seek.js';

const dir = mkdtempSync('node_modules/emby-stream-');
const seconds = 100;
const bytesPerSecond = 500000;
const roundTripMs = 90;
const path = '/proxy/emby/Videos/5/stream.mp4';
const file = join(dir, 'sample.mp4');
let sample, requests = 0;
const server = createServer(async (req, res) => {
  const u = new URL(req.url, 'http://localhost');
  if (u.pathname !== path || u.searchParams.get('MediaSourceId') !== 'light' ||
      u.searchParams.get('Static') !== 'true') return res.writeHead(404).end();
  const match = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
  const start = Number(match?.[1] || 0);
  const end = Math.min(Number(match?.[2] || sample.length - 1), sample.length - 1);
  if (start > end) return res.writeHead(416).end();
  requests++;
  await wait(roundTripMs);
  res.writeHead(match ? 206 : 200, { 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes',
    'Content-Type': 'video/mp4', ...(match ? { 'Content-Range': 'bytes ' + start + '-' + end + '/' + sample.length } : {}) });
  // Fixed 4 Mbps link, plus one simulated outage mid-transfer.
  for (let i = start; i <= end; i += 25000) {
    const chunk = sample.subarray(i, Math.min(i + 25000, end + 1));
    await wait(chunk.length / bytesPerSecond * 1000);
    if (i <= sample.length / 2 && i + chunk.length > sample.length / 2) await wait(2000);
    if (res.destroyed) return;
    res.write(chunk);
  }
  res.end();
});

try {
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error',
    '-f', 'lavfi', '-i', 'testsrc2=size=480x270:rate=24',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100',
    '-t', String(seconds), '-c:v', 'libx264', '-threads', '2', '-preset', 'ultrafast',
    '-b:v', '1350k', '-maxrate', '1350k', '-minrate', '1350k', '-bufsize', '1350k',
    '-x264-params', 'nal-hrd=cbr', '-g', '48', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', file]);
  sample = readFileSync(file);
  const h = host(url => {
    if (url.pathname.endsWith('/Items')) return result([{ ...video, RunTimeTicks: seconds * 1e7 }]);
    if (!url.pathname.endsWith('/PlaybackInfo')) return standard(url);
    const high = trackInfo('mkv', 'aac', { Id: 'heavy', Size: seconds * 10300000 / 8, SupportsTranscoding: false });
    const light = trackInfo('mp4', 'aac', { Id: 'light', Size: sample.length, SupportsTranscoding: false });
    return { PlaySessionId: 'test', MediaSources: [...high.MediaSources, ...light.MediaSources] };
  });
  await h.auth.webLogin();
  const [item] = await h.library.getLikedSongs();
  const output = await h.audio.getAudioSource(item);
  assert.equal(output.boundedRanges, true);
  assert.equal(output.size, sample.length);
  const url = new URL(output.url);
  assert.equal(url.pathname, path);
  assert.equal(url.searchParams.get('MediaSourceId'), 'light');
  // Adapt the mock HTTPS origin to this process's ephemeral loopback fixture.
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const local = 'http://127.0.0.1:' + server.address().port + url.pathname + url.search;
  const decoder = spawn('ffmpeg', ['-nostdin', '-v', 'error', '-i', 'pipe:0', '-map', '0:a:0',
    '-ac', '1', '-ar', '44100', '-f', 's16le', 'pipe:1'], { stdio: ['pipe', 'pipe', 'inherit'] });
  let bytes = 0, audible = false, first, minimum = Infinity;
  const finished = once(decoder, 'close');
  const started = performance.now();
  const elapsed = () => (performance.now() - started) / 1000;
  decoder.stdout.on('data', chunk => {
    bytes += chunk.length;
    if (!audible) audible = chunk.some(x => x !== 0);
    if (first == null && bytes >= 2 * 88200) first = elapsed();
  });
  const monitor = setInterval(() => {
    if (first != null) minimum = Math.min(minimum, bytes / 88200 - (elapsed() - first));
  }, 50);
  try {
    for (let start = 0; start < output.size;) {
      const end = Math.min(output.size, start + (start === 0 ? 100 : 256) * 1024) - 1;
      const r = await fetch(local, { headers: { Range: 'bytes=' + start + '-' + end },
        redirect: 'error', signal: AbortSignal.timeout(7000) });
      assert.equal(r.status, 206);
      assert.equal(r.headers.get('Content-Range'), 'bytes ' + start + '-' + end + '/' + output.size);
      const chunk = Buffer.from(await r.arrayBuffer());
      assert.ok(chunk.equals(sample.subarray(start, end + 1)));
      if (!decoder.stdin.write(chunk)) await once(decoder.stdin, 'drain');
      start = end + 1;
    }
    decoder.stdin.end();
    assert.equal((await finished)[0], 0);
    assert.ok(audible && bytes >= (seconds - 0.1) * 88200);
    console.log(JSON.stringify({ bytes: output.size, requests, decodedSec: bytes / 88200,
      elapsedSec: elapsed(), twoSecondStart: first, minReserveSec: minimum }));
    assert.ok(minimum > 0 && Number.isFinite(minimum));
  } finally {
    clearInterval(monitor);
    decoder.kill();
  }
  await seek(local);
  await h.auth.logout();
} finally {
  server.close();
  server.closeAllConnections();
  rmSync(dir, { recursive: true, force: true });
}
