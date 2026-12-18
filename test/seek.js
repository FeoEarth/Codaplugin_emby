import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import assert from 'node:assert/strict';

// Relay one test stream over loopback so ffmpeg's arguments never contain a
// session token. No caching, manufactured ranges or time-to-byte conversion.
export async function seek(url) {
  const ranges = [];
  const server = createServer(async (req, res) => {
    const controller = new AbortController();
    res.on('close', () => controller.abort());
    try {
      const headers = req.headers.range ? { Range: req.headers.range } : {};
      const remote = await fetch(url, { headers, redirect: 'error', signal: controller.signal });
      const response = {};
      for (const name of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
        if (remote.headers.has(name)) response[name] = remote.headers.get(name);
      }
      if (remote.status === 206) ranges.push(response['content-range']);
      res.writeHead(remote.status, response);
      await pipeline(Readable.fromWeb(remote.body), res);
    } catch {
      res.destroy();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const local = 'http://127.0.0.1:' + server.address().port + '/test';
    const { stdout } = await promisify(execFile)('ffmpeg', ['-nostdin', '-v', 'error', '-fflags', '+fastseek', '-ss', '87',
      '-i', local, '-map', '0:a:0', '-t', '1', '-ac', '1', '-ar', '44100', '-f', 's16le', '-'],
    { encoding: 'buffer', timeout: 15000 });
    assert.ok(stdout.length >= 86000 && stdout.some(x => x !== 0));
    assert.ok(ranges.some(x => /^bytes [1-9]/.test(x)), 'No nonzero network seek');
    console.log('87 s seek offsets', ranges.map(x => x.split('-')[0].slice(6)).join(', '));
  } finally {
    server.close();
    server.closeAllConnections();
  }
}
