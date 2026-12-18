// SPDX-License-Identifier: AGPL-3.0-or-later
export function isApple(coda) {
  return ['ios', 'macos'].includes(coda.device.platform);
}

// Only addresses entered by the user or selected from their Connect list enter
// this parser. A media response must never choose a server or change this base.
export function serverAddress(input) {
  const raw = String(input || '').trim();
  const authority = /^https?:\/\/([^/?#]+)/i.exec(raw)?.[1];
  if (!authority || raw.length > 2048 || /[@\s%]/.test(authority) ||
      /[\\?#\x00-\x1f\x7f]|%(?![a-f\d]{2})|%(?:2f|5c|00|0a|0d)/i.test(raw) ||
      /(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i.test(raw)) return null;
  try {
    const u = new URL(raw);
    if (!u.hostname || u.username || u.password || u.search || u.hash ||
        !['http:', 'https:'].includes(u.protocol) || /:$/.test(authority) ||
        (u.port && !(Number(u.port) > 0 && Number(u.port) <= 65535))) return null;
    // Android's java.net.URI bridge retains explicitly specified default ports.
    if (u.port === (u.protocol === 'https:' ? '443' : '80')) u.port = '';
    return u.origin.toLowerCase() + u.pathname.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

export function identifier(value) {
  return (typeof value === 'string' || Number.isSafeInteger(value)) &&
    /^[A-Za-z0-9_-]{1,160}$/.test(String(value)) ? String(value) : '';
}

export function token(value) {
  return typeof value === 'string' && /^[\x21-\x7e]{1,2048}$/.test(value) ? value : '';
}

export function label(value) {
  return typeof value === 'string'
    ? value.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 300) : '';
}

export function fingerprint(coda, ...parts) {
  return coda.crypto.sha256(JSON.stringify(parts), 'hex').slice(0, 32);
}

export function query(values) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value != null && value !== '') params.append(key, String(value));
  }
  const text = params.toString();
  return text ? '?' + text : '';
}

export function embyHeaders(coda, deviceId, accessToken, uid) {
  const client = 'Emby Client="Coda", Device="Coda", DeviceId="' + deviceId +
    '", Version="' + coda.plugin.version + '"' + (uid ? ', UserId="' + uid + '"' : '');
  const headers = { 'X-Emby-Authorization': client };
  if (accessToken) headers['X-Emby-Token'] = accessToken;
  return headers;
}

// No response bodies, addresses or native exception messages in user-visible errors.
export async function request(coda, url, headers, options = {}) {
  const fail = coda.sources.error;
  let response;
  try {
    response = await coda.net.fetch(url, {
      headers: { Accept: 'application/json', ...headers },
      cookies: false, redirect: 'manual', timeout: 12000, ...options
    });
  } catch (e) {
    if (['permission-denied', 'timeout', 'cancelled', 'rate-limited'].includes(e.code)) throw e;
    throw fail('network', '连接失败，请检查服务器、证书和网络。');
  }
  const status = response.status;
  if (status === 401) throw fail('auth-required', '认证失败，请重新登录。');
  if (status === 403) throw fail('forbidden', '服务器拒绝访问，请检查账号权限。');
  if (status === 404) throw fail('not-found', '找不到指定的资源或接口。');
  if (status === 405 && url.includes('/PlaybackInfo?') && !options.method)
    throw fail('method-not-allowed', '服务器不支持此请求方式。');
  if (status === 429) throw fail('rate-limited', '服务器繁忙，请稍后重试。');
  if (status >= 300 && status < 400) throw fail('redirect', '请填写跳转后的服务器地址。');
  if (!response.ok) throw fail('unavailable', 'Emby 请求失败，HTTP ' + status);
  if (status === 204 || options.method === 'POST' && url.endsWith('/Sessions/Logout')) return;
  try {
    const result = await response.json();
    if (result && typeof result === 'object') return result;
  } catch { /* The proxy may have served its own HTML login page. */ }
  throw fail('invalid-response', '未收到有效的 Emby 数据。');
}

export async function identify(coda, address, expectedId) {
  const bases = /\/emby$/i.test(address) ? [address, address + '/emby'] : [address + '/emby', address];
  for (const base of bases) {
    try {
      const info = await request(coda, base + '/System/Info/Public', {});
      const serverId = identifier(info.Id);
      if (!serverId) throw coda.sources.error('invalid-response', '服务器信息缺少标识。');
      if (expectedId && serverId !== expectedId)
        throw coda.sources.error('server-mismatch', '服务器身份与 Emby Connect 记录不符。');
      return { base, serverId, serverName: label(info.ServerName) || new URL(base).host };
    } catch (e) {
      if (base === bases[1] || !['not-found', 'invalid-response', 'redirect'].includes(e.code)) throw e;
    }
  }
}

// Credentials and media IDs bind a user to one normalized API base AND server ID.
export function scope(coda, { base, serverId, uid }) {
  return 'e' + fingerprint(coda, base, serverId, uid);
}

export function itemKey(session, type, id) {
  return session.userid + '.' + type + '.' + id;
}

export function itemId(coda, session, item, type) {
  const parts = String(item?.id || '').split('.');
  if (parts.length !== 3 || parts[0] !== session.userid || !identifier(parts[2]) ||
      !type.split('|').includes(parts[1]))
    throw coda.sources.error('invalid-argument', '条目与当前服务器或账号不符，请切回原账号。');
  return parts[2];
}
