import test from 'node:test';
import assert from 'node:assert/strict';
import { host, standard, user, authenticated } from './host.js';
import { serverAddress } from '../src/api.js';

test('canonicalizes scheme, host, port, IPv6 and subpaths, rejects ambiguous targets', () => {
  assert.equal(serverAddress(' HTTPS://MUSIC.test:443/反代/a b// '), 'https://music.test/%E5%8F%8D%E4%BB%A3/a%20b');
  assert.equal(serverAddress('http://[fd00::42]:8096/edge/'), 'http://[fd00::42]:8096/edge');
  for (const bad of ['//host', 'ftp://host', 'http://', 'http://@host', 'http://a:b@host',
    'https://host:0', 'https://host:65536', 'http://host:', 'https://host?a=123', 'https://host/#',
    'https://host/../admin', 'https://host/%2e./admin', 'https://host/%2F', 'https://a\\@b', 'https://host/%zz']) {
    assert.equal(serverAddress(bad), null, bad);
  }
});

test('requires explicit cleartext consent before any HTTP request', async () => {
  const h = host(standard, [{ ...user, address: 'http://nas.test:8096' }]);
  await assert.rejects(h.auth.webLogin(), { code: 'cancelled' });
  assert.equal(h.requests.length, 0);
  assert.equal(h.pages[0].closed, true);
});

test('manual auth, scoped identity, no password in saved credentials, no double /emby', async () => {
  const h = host(standard, [{ ...user, address: 'http://nas.test:8096/proxy/emby/', allowHttp: true }]);
  const { credentials, profile } = await h.auth.webLogin();
  const [discover, auth] = h.requests;
  assert.equal(discover.url.href, 'http://nas.test:8096/proxy/emby/System/Info/Public');
  assert.equal(auth.url.href, 'http://nas.test:8096/proxy/emby/Users/AuthenticateByName');
  assert.equal(auth.init.json.Pw, user.password);
  assert.equal(auth.init.json.Username, user.name);
  assert.equal(auth.init.headers['X-Emby-Token'], undefined);
  assert.match(auth.init.headers['X-Emby-Authorization'], /^Emby Client="Coda", Device="Coda", DeviceId="[a-f0-9]{32}"/);
  assert.equal(credentials.userid, profile.userId);
  assert.equal(credentials.uid, '001');
  assert.equal(Object.values(credentials).every(v => typeof v === 'string'), true);
  assert.ok(!JSON.stringify(credentials).includes(user.password));
  assert.ok(!JSON.stringify(profile).includes(authenticated.AccessToken));
  assert.equal(h.pages[0].file, 'login.js');
  assert.equal(h.pages[0].closed, true);
  const fresh = host();
  await fresh.auth.restoreSession(credentials);
  assert.equal(await fresh.auth.validate(credentials), 'valid');
  assert.equal(fresh.requests.at(-1).init.headers['X-Emby-Token'], authenticated.AccessToken);
  assert.equal((await fresh.auth.getProfile(credentials)).userId, profile.userId);
  await fresh.auth.logout();
  assert.equal(fresh.requests.at(-1).url.pathname, '/proxy/emby/Sessions/Logout');
  await assert.rejects(fresh.search.searchSongs('music', 1, 0), { code: 'auth-required' });
});

test('a proxy that already maps /emby is probed without sending credentials twice', async () => {
  const h = host(url => url.pathname.includes('/proxy/emby/') ? 404 : standard(url));
  const { credentials } = await h.auth.webLogin();
  assert.equal(credentials.base, 'https://music.test:8920/proxy');
  assert.equal(h.requests.filter(x => x.init.method === 'POST').length, 1);
  for (const { init } of h.requests) {
    assert.equal(init.redirect, 'manual');
    assert.equal(init.cookies, false);
  }
});

test('auth redirect is never replayed and the same form supports a safe retry', async () => {
  let n = 0;
  const h = host(url => url.pathname.endsWith('ByName') && n++ === 0 ? 307 : standard(url), [user, user]);
  await h.auth.webLogin();
  assert.equal(n, 2);
  assert.match(h.forms[1].error, /跳转/);
  assert.ok(h.requests.every(r => r.url.host === 'music.test:8920'));
});

test('401 expires the session, network and permission failures do not erase the account', async () => {
  let code = 503;
  const h = host(url => url.pathname.endsWith('/001') ? code : standard(url));
  const { credentials } = await h.auth.webLogin();
  assert.equal(await h.auth.validate(credentials), 'unknown');
  code = 403;
  assert.equal(await h.auth.validate(credentials), 'unknown');
  code = 401;
  assert.equal(await h.auth.validate(credentials), 'invalid');
  await assert.rejects(h.library.getLikedSongs(), { code: 'auth-required' });
  await h.auth.restoreSession(credentials);
  await assert.rejects(h.auth.restoreSession({ ...credentials, base: 'https://other.test/emby' }), { code: 'auth-required' });
  await assert.rejects(h.library.getLikedSongs(), { code: 'auth-required' });
});

test('explicit revoke reports failure, local logout still completes offline', async () => {
  const h = host(url => {
    if (url.pathname.endsWith('/Logout')) throw Error('network error with sensitive test string');
    return standard(url);
  });
  const { credentials } = await h.auth.webLogin();
  await assert.rejects(h.auth.revoke(credentials), err => err.code === 'network' && !/sensitive/.test(err.message));
  assert.equal(await h.auth.validate(credentials), 'valid');
  await h.auth.logout();
  assert.equal(await h.auth.validate(credentials), 'invalid');
});

const connect = { mode: 'connect', name: 'me@example.com', password: 'connect-password' };
const choose = { mode: 'choose', index: 0 };
const cloud = 'https://connect.emby.media';
function service(url) {
  switch (url.pathname) {
    case '/service/user/authenticate': return { User: { Id: '42' }, AccessToken: 'cloud-token' };
    case '/service/servers': return [
      { SystemId: 'server1', AccessKey: 'server-key', Name: 'Library', Url: user.address, LocalAddress: 'http://10.0.1.2:8096' },
      { SystemId: 'server2', AccessKey: 'never-used', Name: 'Other', Url: 'https://other.test/' }
    ];
    case '/proxy/emby/Connect/Exchange': return { LocalUserId: '001', AccessToken: 'local-token' };
    default: return standard(url);
  }
}

test('Connect login, explicit server selection, exchange, scoped credentials and revocation', async () => {
  const h = host(service, [connect, choose]);
  const { credentials } = await h.auth.webLogin();
  assert.equal(h.forms[1].rows.length, 3);
  assert.doesNotMatch(JSON.stringify(h.forms), /cloud-token|server-key|never-used|connect-password/);
  assert.doesNotMatch(JSON.stringify(credentials), /cloud-token|never-used|connect-password/);
  assert.equal(credentials.accessKey, 'server-key');
  assert.equal(credentials.accessToken, 'local-token');
  assert.equal(credentials.uid, '001');
  const [login, list, discover, exchange, profile] = h.requests;
  assert.equal(login.url.href, cloud + '/service/user/authenticate');
  assert.equal(login.init.form.rawpw, connect.password);
  assert.equal(login.init.form.nameOrEmail, connect.name);
  assert.equal(list.url.href, cloud + '/service/servers?userId=42');
  assert.equal(list.init.headers['X-Connect-UserToken'], 'cloud-token');
  assert.ok(list.init.headers['X-Application'].startsWith('Coda/'));
  assert.equal(discover.init.headers['X-Emby-Token'], undefined);
  assert.equal(exchange.init.headers['X-Emby-Token'], 'server-key');
  assert.equal(exchange.url.searchParams.get('ConnectUserId'), '42');
  assert.equal(profile.init.headers['X-Emby-Token'], 'local-token');
  await h.auth.revoke(credentials);
  for (const { url, init } of h.requests.slice(2)) {
    assert.equal(url.host, 'music.test:8920');
    assert.doesNotMatch(JSON.stringify(init), /cloud-token|never-used|connect-password/);
  }
  await assert.rejects(h.library.getLikedSongs(), { code: 'auth-required' });
});

test('Connect rejects an unselected address, HTTP without confirmation and mismatched server ID', async () => {
  const h = host(url => url.pathname.endsWith('/Public') ? { Id: 'wrong' } : service(url),
    [connect, { mode: 'choose', index: 99, address: 'https://untrusted.test' }, { ...choose, index: 1 }, choose]);
  await assert.rejects(h.auth.webLogin(), { code: 'cancelled' });
  assert.equal(h.requests.length, 3);
  assert.match(h.forms.at(-1).error, /服务器 ID/);
  assert.equal(h.requests.at(-1).url.host, 'music.test:8920');
  assert.ok(h.requests.every(x => !x.init.headers['X-Emby-Token']));
});

test('restored Connect account uses only one exchange per connection and rejects changed local user', async () => {
  const sign = host(url => url.pathname.endsWith('/authenticate') ?
    { ConnectUserId: '42', ConnectAccessToken: 'cloud-token' } : service(url), [connect, choose]);
  const { credentials } = await sign.auth.webLogin();
  let wrong = false;
  const h = host(url => url.pathname.endsWith('/Exchange') ?
    { LocalUserId: wrong ? '002' : '001', AccessToken: 'renewed' } : service(url));
  await h.auth.restoreSession(credentials);
  await Promise.all([h.library.getLikedSongs(), h.search.searchSongs('a', 3, 0)]);
  assert.equal(h.requests.filter(x => x.url.pathname.endsWith('/Exchange')).length, 1);
  assert.equal(h.requests.at(-1).init.headers['X-Emby-Token'], 'renewed');
  assert.equal(h.requests[0].url.host, 'music.test:8920');
  wrong = true;
  await h.auth.restoreSession(credentials);
  await assert.rejects(h.library.getLikedSongs(), { code: 'auth-required' });
});

test('same item and server ID on different accounts, origins and proxy paths cannot share handles or covers', async () => {
  const h = host();
  const first = await h.auth.webLogin();
  const track = (await h.library.getLikedSongs())[0];
  const ids = new Set([track.id]);
  for (const [address, uid] of [[user.address, '002'], ['https://other.test/proxy', '001'], ['https://music.test:8920/second', '001']]) {
    const other = host(url => url.pathname.endsWith('ByName') ? { ...authenticated, User: { Id: uid } } : standard(url),
      [{ ...user, address }]);
    const next = await other.auth.webLogin();
    assert.notEqual(next.profile.userId, first.profile.userId);
    const current = (await other.library.getLikedSongs())[0];
    assert.notEqual(current.coverUrl, track.coverUrl);
    ids.add(current.id);
    const before = other.requests.length;
    await assert.rejects(other.audio.getAudioSource(track), { code: 'invalid-argument' });
    await assert.rejects(other.catalog.getAlbumDetail(track.album), { code: 'invalid-argument' });
    assert.equal(other.requests.length, before);
  }
  assert.equal(ids.size, 4);
});

test('late data is discarded after logout', async () => {
  let release, entered;
  const start = new Promise(resolve => { entered = resolve; });
  const h = host(url => {
    if (!url.pathname.endsWith('/Items')) return standard(url);
    entered();
    return new Promise(resolve => { release = () => resolve(standard(url)); });
  });
  await h.auth.webLogin();
  const pending = h.library.getLikedSongs();
  await start;
  await h.auth.logout();
  release();
  await assert.rejects(pending, { code: 'cancelled' });
});

test('replacing the server at a saved URL does not expose the local token on restore or logout', async () => {
  const { credentials } = await host().auth.webLogin();
  const other = host(() => ({ Id: 'replaced' }));
  await other.auth.restoreSession(credentials);
  assert.equal(await other.auth.validate(credentials), 'invalid');
  await other.auth.logout();
  assert.ok(other.requests.length > 0);
  assert.ok(other.requests.every(r => !r.init.headers['X-Emby-Token'] && r.url.pathname.endsWith('/Public')));
});

test('an audio-only login needs explicit consent before using full video if the user cannot transcode', async () => {
  const listener = { ...authenticated.User, Policy: { EnableAudioPlaybackTranscoding: false } };
  for (const decision of ['auto', 'audio', null]) {
    const h = host(url => url.pathname.endsWith('/Users/001') ? listener : standard(url),
      [{ ...user, audioOnly: true }, decision]);
    if (decision === null) await assert.rejects(h.auth.webLogin(), { code: 'cancelled' });
    else {
      const { credentials } = await h.auth.webLogin();
      assert.equal(credentials.video, decision);
      assert.ok(!JSON.stringify(credentials).includes('Policy'));
    }
    assert.equal(h.forms.length, 2);
    assert.equal(h.requests.filter(x => x.init.method === 'POST').length, 1);
  }
  const h = host(url => url.pathname.endsWith('ByName') ? { ...authenticated, User: listener } : standard(url),
    [{ ...user, audioOnly: true }, 'auto']);
  assert.equal((await h.auth.webLogin()).credentials.video, 'auto');
  assert.equal(h.requests.length, 2);
});

test('Connect checks the selected server policy without exposing the local token to the login page', async () => {
  const h = host(url => url.pathname.endsWith('/Users/001')
    ? { ...authenticated.User, Policy: { EnableAudioPlaybackTranscoding: false } } : service(url),
    [connect, { ...choose, audioOnly: true }, 'audio']);
  const { credentials } = await h.auth.webLogin();
  assert.equal(credentials.video, 'audio');
  assert.equal(h.forms.length, 3);
  assert.doesNotMatch(JSON.stringify(h.forms), /local-token|server-key|connect-password/);
});
