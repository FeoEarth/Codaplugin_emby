// SPDX-License-Identifier: AGPL-3.0-or-later
import { embyHeaders, fingerprint, identifier, identify, label, query, request, scope, serverAddress, token } from './api.js';
import { nodeRule } from './transfer.js';

const CONNECT = 'https://connect.emby.media/service';

function requireAccount(coda, ok) {
  if (!ok) throw coda.sources.error('auth-required', '账号或会话无效，请重新登录。');
}

function profile(s) {
  return { userId: s.userid, nickname: s.name + ' · ' + s.serverName };
}

function device(coda, base, login) {
  return fingerprint(coda, coda.device.deviceId, base, login);
}

async function connectList(coda, nameOrEmail, rawpw) {
  const headers = { 'X-Application': 'Coda/' + coda.plugin.version };
  // Use the wire format of Emby Web. Both published Connect response shapes exist.
  const result = await request(coda, CONNECT + '/user/authenticate', headers, {
    method: 'POST', form: { nameOrEmail, rawpw }
  });
  const connectId = identifier(result.User?.Id ?? result.ConnectUserId ?? result.UserId);
  const access = token(result.AccessToken ?? result.ConnectAccessToken);
  requireAccount(coda, connectId && access);
  const servers = await request(coda, CONNECT + '/servers' + query({ userId: connectId }),
    { ...headers, 'X-Connect-UserToken': access });
  if (!Array.isArray(servers)) throw coda.sources.error('invalid-response', '无效的服务器列表。');
  const choices = [];
  for (const server of servers) {
    const serverId = identifier(server?.SystemId);
    const accessKey = token(server?.AccessKey);
    if (!serverId || !accessKey) continue;
    const seen = new Set();
    for (const value of [server.Url, server.LocalAddress]) {
      const address = serverAddress(value);
      if (!address || seen.has(address)) continue;
      seen.add(address);
      choices.push({ connectId, accessKey, serverId, address, name: label(server.Name) || 'Emby' });
    }
  }
  if (!choices.length) throw coda.sources.error('no-server', '此 Connect 账号没有可连接的服务器。');
  return choices;
}

async function exchange(coda, s) {
  const data = await request(coda, s.base + '/Connect/Exchange' +
    query({ format: 'json', ConnectUserId: s.connectId }), embyHeaders(coda, s.deviceId, s.accessKey));
  const uid = identifier(data.LocalUserId);
  const accessToken = token(data.AccessToken);
  requireAccount(coda, uid && accessToken && (!s.uid || uid === s.uid));
  return { uid, accessToken };
}

async function signIn(coda, action, choices) {
  const choice = action.mode === 'choose' && Number.isInteger(action.index) && choices[action.index];
  if (action.mode !== 'manual' && !choice) throw coda.sources.error('invalid-argument', '请选择服务器。');
  const address = choice ? choice.address : serverAddress(action.address);
  if (!address || (address.startsWith('http:') && action.allowHttp !== true))
    throw coda.sources.error('invalid-argument', '请核对服务器地址和 HTTP 授权。');
  const s = await identify(coda, address, choice?.serverId);
  s.video = action.audioOnly ? 'audio' : 'auto';
  if (s.video === 'auto' && coda.device.platform === 'android' && s.base.startsWith('https://') &&
      ['continuous', 'ranges'].includes(action.videoRead)) s.videoRead = action.videoRead;
  if (s.video === 'auto' && coda.device.platform === 'android' && action.videoNode) {
    s.videoNode = nodeRule(s.base, action.videoNode);
    if (!s.videoNode) throw coda.sources.error('invalid-node', '播放节点域名无效。');
  }
  let user;
  if (choice) {
    s.connectId = choice.connectId;
    s.accessKey = choice.accessKey;
    s.deviceId = device(coda, s.base, 'connect:' + s.connectId);
    Object.assign(s, await exchange(coda, s));
    user = await request(coda, s.base + '/Users/' + s.uid, embyHeaders(coda, s.deviceId, s.accessToken, s.uid));
    requireAccount(coda, identifier(user.Id) === s.uid);
    s.name = label(user.Name) || 'Emby Connect';
  } else {
    const name = action.name.trim();
    s.deviceId = device(coda, s.base, 'local:' + name);
    const result = await request(coda, s.base + '/Users/AuthenticateByName', embyHeaders(coda, s.deviceId), {
      method: 'POST', json: { Username: name, Pw: action.password }
    });
    user = result.User;
    s.uid = identifier(user?.Id);
    s.accessToken = token(result.AccessToken);
    requireAccount(coda, s.uid && s.accessToken && (!result.ServerId || result.ServerId === s.serverId));
    s.name = label(user.Name) || name;
    if (s.video === 'audio' && !user.Policy) {
      user = await request(coda, s.base + '/Users/' + s.uid, embyHeaders(coda, s.deviceId, s.accessToken, s.uid));
      requireAccount(coda, identifier(user.Id) === s.uid);
    }
  }
  s.userid = scope(coda, s);
  return { s, askVideo: s.video === 'audio' && user.Policy?.EnableAudioPlaybackTranscoding === false };
}

function readAccount(coda, s) {
  requireAccount(coda, s && s.base && serverAddress(s.base) === s.base &&
    identifier(s.uid) && identifier(s.serverId) && identifier(s.deviceId) && token(s.accessToken) &&
    (!s.connectId && !s.accessKey || identifier(s.connectId) && token(s.accessKey)) &&
    s.userid === scope(coda, s));
  return { ...s };
}

function loginError(error) {
  return ({
    'auth-required': '认证失败，请核对账号、密码或服务器授权。',
    'permission-denied': '请在 Coda 的网络权限中授权该地址。内网、HTTP 和明文凭证需要单独开启。',
    'forbidden': '服务器拒绝访问，请确认普通账号已获授权。',
    'not-found': '找不到 Emby 接口，请检查反代路径。请勿填写 /web 页面地址。',
    'invalid-response': '未收到 Emby 数据，请核对服务器地址和反代设置。',
    'invalid-argument': '请检查服务器地址和 HTTP 授权。',
    'invalid-node': '请填写与服务器同级的节点域名，如 edge.example.com 或 *.example.com，不确定请留空。',
    'rate-limited': '请求过于频繁，请稍后重试。',
    'no-server': '此账号没有可用的服务器，请先在 Emby 中关联。',
    'server-mismatch': '服务器 ID 与 Connect 记录不符，已停止连接。',
    'redirect': '服务器要求跳转，请直接填写最终地址。'
  })[error.code] || '无法连接，请检查地址、网络和证书后重试。';
}

export function accounts(coda) {
  let active;
  let attempt;

  // Android starts a new script context on account switch. Also guard against
  // late completions when another v1 host reuses a context.
  function check(session) {
    if (active !== session) throw coda.sources.error('cancelled', '账号已切换。');
  }

  function select(s, restore) {
    active = { credentials: readAccount(coda, s), reconnect: restore };
  }

  async function current() {
    const session = active;
    requireAccount(coda, session && !session.invalid);
    const s = session.credentials;
    if (session.reconnect) {
      // Check the saved server before releasing any secret, including after
      // replacing a service at the same reverse-proxy path. Share the check
      // and the Connect exchange across concurrent calls on this activation.
      if (!session.pending) session.pending = (async () => {
        await verifyServer(s);
        check(session);
        if (s.connectId) {
          const renewed = await exchange(coda, s);
          check(session);
          s.accessToken = renewed.accessToken;
        }
        session.reconnect = false;
      })().finally(() => { session.pending = null; });
      await session.pending;
    }
    check(session);
    return s;
  }

  async function use(operation) {
    const session = active;
    try {
      const s = await current();
      const get = async (path, values, timeout = 12000) => {
        check(session);
        const data = await request(coda, s.base + path + query(values || {}),
          embyHeaders(coda, s.deviceId, s.accessToken, s.uid), { timeout });
        check(session);
        return data;
      };
      check(session);
      const probe = async url => {
        check(session);
        if (!s.videoNode || !url.startsWith(s.base + '/play/video/'))
          throw coda.sources.error('invalid-argument', '播放地址无效。');
        const response = await coda.net.fetch(url, {
          method: 'GET', headers: { Range: 'bytes=0-0' }, userAgent: 'Coda Android',
          cookies: false, redirect: 'manual', timeout: 1800
        });
        check(session);
        return response;
      };
      const result = await operation(s, get, probe);
      check(session);
      return result;
    } catch (e) {
      if (session && ['auth-required', 'server-mismatch'].includes(e.code)) session.invalid = true;
      throw e;
    }
  }

  async function webLogin() {
    const owner = {};
    attempt = owner;
    const cancelled = () => { throw coda.sources.error('cancelled', '已取消登录。'); };
    const assertOpen = () => { if (attempt !== owner) cancelled(); };
    // Android and Windows create an isolated empty document. Apple actually
    // navigates, so use a pinned plain text resource with no remote application.
    const url = 'https://raw.githubusercontent.com/FeoEarth/Codaplugin_emby/v' + coda.plugin.version + '/plugin.json';
    let choices = [];
    try {
      const page = owner.page = await coda.ui.openPage({ url });
      assertOpen();
      await page.runScript('login.js');
      await page.show({ title: '连接 Emby' });
      let error = '';
      while (true) {
        assertOpen();
        const rows = choices.map(({ name, address }) => ({ name, address }));
        const action = await page.evaluate('return window.embyLogin.next(rows, error, android)', {
          rows, error, android: coda.device.platform === 'android'
        });
        assertOpen();
        if (!action || action.mode === 'cancel') cancelled();
        error = '';
        if (action.mode === 'back') { choices = []; continue; }
        try {
          if (action.mode === 'connect') {
            choices = await connectList(coda, action.name.trim(), action.password);
            continue;
          }
          const { s, askVideo } = await signIn(coda, action, choices);
          action.password = '';
          assertOpen();
          if (askVideo) {
            const decision = await page.evaluate('return window.embyLogin.videoChoice()');
            assertOpen();
            if (decision !== 'audio' && decision !== 'auto') cancelled();
            s.video = decision;
          }
          if (await page.evaluate('return window.embyLogin.dismissed()')) cancelled();
          assertOpen();
          select(s, false);
          return { credentials: s, profile: profile(s), nickname: profile(s).nickname };
        } catch (e) {
          if (e.code === 'cancelled' || e.code === 'page-lost') throw e;
          error = loginError(e);
        } finally {
          action.password = '';
        }
      }
    } finally {
      if (attempt === owner) attempt = null;
      if (owner.page) await owner.page.close().catch(() => {});
    }
  }

  async function cancelLogin() {
    const owner = attempt;
    attempt = null;
    if (owner?.page) await owner.page.close();
  }

  async function verifyServer(s) {
    const info = await request(coda, s.base + '/System/Info/Public', {});
    if (info.Id !== s.serverId)
      throw coda.sources.error('server-mismatch', '服务器身份已变更，请重新登录。');
  }

  async function end(s, strict, verify) {
    try {
      if (verify) await verifyServer(s);
      await request(coda, s.base + '/Sessions/Logout', embyHeaders(coda, s.deviceId, s.accessToken, s.uid),
        { method: 'POST', json: {} });
    } catch (e) {
      if (strict && e.code === 'not-found')
        throw coda.sources.error('unsupported', '服务器未提供撤销会话接口。可移除本机账号，并在服务器端撤销登录。');
      if (strict && e.code !== 'auth-required') throw e;
    }
  }

  const auth = {
    webLogin, cancelLogin,
    async restoreSession(credentials) {
      active = null;
      select(credentials, true);
    },
    async getProfile(credentials) {
      return profile(readAccount(coda, credentials));
    },
    async validate(credentials) {
      if (!active || (credentials && credentials.userid !== active.credentials.userid)) return 'invalid';
      try {
        return await use(async (s, get) => {
          const user = await get('/Users/' + s.uid);
          requireAccount(coda, identifier(user.Id) === s.uid);
          return 'valid';
        });
      } catch (e) {
        return ['auth-required', 'server-mismatch'].includes(e.code) ? 'invalid' : 'unknown';
      }
    },
    async logout() {
      const previous = active;
      active = null;
      if (previous) await end(previous.credentials, false, previous.reconnect);
    },
    async revoke(credentials) {
      const s = readAccount(coda, credentials);
      const previous = active;
      const matches = previous?.credentials.userid === s.userid;
      await end(matches ? previous.credentials : s, true, !matches || previous.reconnect);
      if (matches && active === previous) active = null;
    }
  };
  return { auth, use, dispose() { active = null; attempt = null; } };
}
