// SPDX-License-Identifier: AGPL-3.0-or-later
import { embyHeaders, fingerprint, identifier, identify, isApple, label, query, request, scope, serverAddress, token } from './api.js';
import { nodeRule } from './transfer.js';

const CONNECT = 'https://connect.emby.media/service';
// WKWebView navigates to a real HTTPS URL. GitHub Raw's sandbox prevents
// form events there. Pin this repo's inert text by commit and check it before
// injecting the packaged script. The placeholder receives no form data.
const APPLE_PAGE = 'https://cdn.jsdelivr.net/gh/FeoEarth/Codaplugin_emby@2280c92125674bd24a6a61813d00b25fa534d9c2/docs/apple-login.txt';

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

async function readUser(coda, s) {
  const user = await request(coda, s.base + '/Users/' + s.uid, embyHeaders(coda, s.deviceId, s.accessToken, s.uid));
  requireAccount(coda, identifier(user.Id) === s.uid);
  return user;
}

function updateAudioPolicy(s, user) {
  const allowed = user.Policy?.EnableAudioPlaybackTranscoding;
  if (allowed === false) s.audioTranscoding = 'denied';
  if (allowed === true) delete s.audioTranscoding;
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
    user = await readUser(coda, s);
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
    if (s.video === 'audio' && !user.Policy) user = await readUser(coda, s);
  }
  s.userid = scope(coda, s);
  const denied = user.Policy?.EnableAudioPlaybackTranscoding === false;
  updateAudioPolicy(s, user);
  return { s, askVideo: s.video === 'audio' && denied };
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
  const apple = isApple(coda);
  let active;
  let attempt;

  // Android starts a new script context on account switch. Also guard against
  // late completions when another v1 host reuses a context.
  function check(session) {
    if (active !== session) throw coda.sources.error('cancelled', '账号已切换。');
  }

  function select(s, restore) {
    active = { credentials: readAccount(coda, s), savedToken: s.accessToken, reconnect: restore };
  }

  function selected(s) {
    return !!active && s?.userid === active.credentials.userid &&
      (s.accessToken === active.savedToken || s.accessToken === active.credentials.accessToken);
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
        let renew = !!s.connectId;
        if (renew && apple) {
          // A successful refresh is pushed back to restoreSession by Swift.
          // Reuse a valid token so this cannot cause an exchange loop.
          try {
            updateAudioPolicy(s, await readUser(coda, s));
            renew = false;
          } catch (error) {
            if (error.code !== 'auth-required') throw error;
          }
          check(session);
        }
        if (renew) {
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
      const call = async (path, values, timeout = 12000, json) => {
        check(session);
        const data = await request(coda, s.base + path + query(values || {}),
          embyHeaders(coda, s.deviceId, s.accessToken, s.uid),
          json === undefined ? { timeout } : { timeout, method: 'POST', json });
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
      const result = await operation(s, call, probe);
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
    const url = apple ? APPLE_PAGE :
      'https://raw.githubusercontent.com/FeoEarth/Codaplugin_emby/v' + coda.plugin.version + '/plugin.json';
    let choices = [];
    try {
      const page = owner.page = await coda.ui.openPage({ url });
      assertOpen();
      if (apple && await page.evaluate(
        'return window === window.top && location.href === expected && document.contentType === "text/plain" && document.body.textContent.trim() === marker',
        { expected: url, marker: 'Coda Emby sign-in page v1' }) !== true)
        throw coda.sources.error('page-lost', '登录页校验失败，已停止登录。请检查 jsDelivr 的连接。');
      assertOpen();
      await page.runScript('login.js');
      await page.show({ title: '连接 Emby' });
      let error = '';
      while (true) {
        assertOpen();
        const rows = choices.map(({ name, address }) => ({ name, address }));
        const action = await page.evaluate('return window.embyLogin.next(rows, error, android, apple)', {
          rows, error, android: coda.device.platform === 'android', apple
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
          // Apple can save an account without switching. Only restoreSession
          // activates it, including when this is the first sign-in.
          if (!apple) select(s, false);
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
      try {
        if (apple && credentials && !selected(credentials)) {
          const other = readAccount(coda, credentials);
          await verifyServer(other);
          try {
            await readUser(coda, other);
          } catch (error) {
            // An inactive Connect account may still be renewable. Never
            // exchange its server key during a background validity check.
            if (other.connectId && error.code === 'auth-required') return 'unknown';
            throw error;
          }
          return 'valid';
        }
        if (!active || (credentials && credentials.userid !== active.credentials.userid)) return 'invalid';
        return await use(async (s, get) => {
          const user = await get('/Users/' + s.uid);
          requireAccount(coda, identifier(user.Id) === s.uid);
          updateAudioPolicy(s, user);
          return 'valid';
        });
      } catch (e) {
        return ['auth-required', 'server-mismatch'].includes(e.code) ? 'invalid' : 'unknown';
      }
    },
    async logout() {
      const previous = active;
      active = null;
      // On Apple this is also called for a local switch. The separate
      // revoke operation receives the credentials the user wants to end.
      if (!apple && previous) await end(previous.credentials, false, previous.reconnect);
    },
    async revoke(credentials) {
      const s = readAccount(coda, credentials);
      const previous = active;
      const matches = selected(s);
      await end(matches ? previous.credentials : s, true, !matches || previous.reconnect);
      if (matches && active === previous) active = null;
    }
  };
  if (apple) auth.refreshSession = async credentials => {
    if (!selected(credentials) || !active.credentials.connectId) return {};
    const s = await current();
    return s.accessToken === credentials.accessToken ? {} : { credentials: { ...s } };
  };
  return { auth, use, dispose() { active = null; attempt = null; } };
}
