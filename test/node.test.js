// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { host, result, standard, trackInfo, user, video } from './host.js';
import { nodeRule, playbackNode } from '../src/transfer.js';

const base = 'https://tv.example.test/proxy/emby';
const ticket = '/play/video/testTicket?api_key=sample%2Btoken%3D';
const grant = base + ticket;
const edge = 'edge.example.test';
const target = grant.replace('tv.example.test', edge);
const info = trackInfo('mkv', 'aac', {
  ItemId: video.Id, DirectStreamUrl: ticket, SupportsDirectStream: true, SupportsTranscoding: false
});
async function open(rule, handleProbe = () => Response.redirect(target), options = {}) {
  const h = host((url, init) => {
    if (init.headers?.Range === 'bytes=0-0') return handleProbe(url, init);
    if (url.pathname.endsWith('/PlaybackInfo')) return info;
    if (url.pathname.endsWith('/Items')) return result([video]);
    return standard(url);
  }, [{ ...user, address: 'https://tv.example.test/proxy', videoNode: rule, ...options }]);
  const { credentials } = await h.auth.webLogin();
  const [item] = await h.library.getLikedSongs();
  return { h, credentials, item, probes: () => h.requests.filter(x => x.init.headers?.Range === 'bytes=0-0') };
}

test('direct node use requires explicit consent, issues one probe for coalesced requests, never fetches the target', async () => {
  for (const rule of [undefined, edge, '*.example.test']) {
    const { h, credentials, item, probes } = await open(rule);
    await h.auth.restoreSession(credentials);
    await h.audio.qualityOptions(item);
    assert.equal(probes().length, 0);
    const [first, other] = await Promise.all([h.audio.getAudioSource(item), h.audio.getAudioSource(item)]);
    assert.equal(first.url, rule ? target : grant);
    assert.equal(first.url, other.url);
    assert.equal(first.boundedRanges, true);
    assert.equal(probes().length, rule ? 1 : 0);
    if (rule) {
      const [{ init, url }] = probes();
      assert.equal(url.href, grant);
      assert.equal(init.cookies, false);
      assert.equal(init.redirect, 'manual');
      assert.equal(init.method, 'GET');
      assert.deepEqual(Object.keys(init.headers), ['Range']);
      assert.equal(init.userAgent, 'Coda Android');
      assert.ok(init.timeout < 2000);
      assert.match(first.title, /节点直达/);
      const retry = await h.audio.getAudioSource({ ...item, refreshAudio: true });
      assert.equal(retry.url, grant);
      assert.equal(probes().length, 1);
    }
    assert.ok(h.requests.every(x => x.url.hostname === 'tv.example.test'));
    assert.doesNotMatch(JSON.stringify([item, credentials, await h.audio.qualityOptions(item)]), /testTicket|api_key/);
  }
});

test('a node cannot change the resource, port, transport, credentials, signature, or approved sibling host', () => {
  for (const location of [
    null, grant, target.replace('https:', 'http:'), target.replace(edge, edge + ':9443'),
    target.replace(edge, edge + '.other.test'), target.replace(edge, 'attacker.test'),
    target.replace(edge, 'double.' + edge), target.replace(edge, edge + '@other.test'),
    target.replace(edge, 'user:pw@' + edge), target.replace(edge, '127.0.0.1'), target.replace(edge, '[::1]'),
    target.replace('testTicket', 'different'), target.replace('sample', 'changed'),
    target.replace('/proxy', '/other'), target.replace('/proxy', '/proxy/../proxy'),
    target + '#hash', target + '&api_key=malicious', target + ', ' + target, target + '\n'
  ]) assert.equal(playbackNode(base, '*.example.test', grant, location), undefined);
  assert.equal(playbackNode(base, 'other.example.test', grant, target), undefined);
  assert.equal(playbackNode(base, '*.example.test', grant, target), target);
  const port = v => v.replace('.test/', '.test:8920/');
  assert.equal(playbackNode(port(base), edge, port(grant), port(target)), port(target));
  for (const value of ['*.test', '*', 'https://' + edge, edge + ':8080', '*.other.test',
    'a.b.example.test', 'node..example.test', 'other.test', 'username@' + edge])
    assert.equal(nodeRule(base, value), undefined);
  assert.equal(nodeRule(base.replace('https:', 'http:'), edge), undefined);
  assert.equal(nodeRule('https://192.168.1.1', '*.168.1.1'), undefined);
  assert.equal(nodeRule('https://[::1]', edge), undefined);
});

test('unsupported optional probe and nonmatching redirects retain native routing, rate limits are respected', async () => {
  for (const handle of [() => new Response(null, { status: 405 }), () => new Response(null, { status: 200 }),
    () => Response.redirect(target.replace(edge, 'wrong.example.test')),
    () => { throw Object.assign(Error(), { code: 'timeout' }); }]) {
    const { h, item, probes } = await open(edge, handle);
    assert.equal((await h.audio.getAudioSource(item)).url, grant);
    assert.equal(probes().length, 1);
  }
  for (const [status, code] of [[403, 'forbidden'], [429, 'rate-limited']]) {
    const { h, item, probes } = await open(edge, () => new Response(null, { status }));
    await assert.rejects(h.audio.getAudioSource(item), { code });
    assert.equal(probes().length, 1);
  }
});

test('late node results are dropped after an account switch', async () => {
  let signal, complete;
  const started = new Promise(resolve => { signal = resolve; });
  const wait = new Promise(resolve => { complete = resolve; });
  const { h, item, credentials } = await open(edge, () => { signal(); return wait; });
  const loading = h.audio.getAudioSource(item);
  await started;
  await h.auth.restoreSession({ ...credentials, videoNode: undefined });
  complete(Response.redirect(target));
  await assert.rejects(loading, { code: 'cancelled' });
  assert.equal((await h.audio.getAudioSource(item)).url, grant);
});
