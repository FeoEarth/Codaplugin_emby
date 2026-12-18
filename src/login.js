// SPDX-License-Identifier: AGPL-3.0-or-later
// Executed only in the host's isolated login page. No network, storage or
// template substitutions. Server-provided display strings always use textContent.
(() => {
  'use strict';
  const viewport = document.createElement('meta');
  viewport.name = 'viewport';
  viewport.content = 'width=device-width, initial-scale=1';
  if (!document.querySelector('meta[name=viewport]')) document.head.append(viewport);
  document.body.innerHTML = [
    '<style>',
    ':root{color-scheme:light dark;--bg:#f7f9f7;--text:#17251e;--soft:#59695f;--line:#ced8d0;--box:white;--tab:#e6ede8;--green:#197146;--warn:#9e4013}',
    '@media(prefers-color-scheme:dark){:root{--bg:#121713;--text:#eef4ef;--soft:#b3c4b9;--line:#425148;--box:#1d251f;--tab:#27332b;--green:#80dc9e;--warn:#ffad7f}}',
    '*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.5 system-ui,sans-serif}',
    'main{max-width:452px;margin:auto;padding:clamp(16px,5vw,32px) 20px}header{display:flex;align-items:center;gap:13px;margin-bottom:22px}',
    'svg{flex:none}h1{font-size:23px;letter-spacing:-.5px;margin:0}p{font-size:13px;color:var(--soft);margin:4px 0 0;overflow-wrap:anywhere}',
    'nav{display:flex;background:var(--tab);border-radius:13px;padding:4px;gap:4px}button{cursor:pointer;color:inherit;background:none;border:0;font:inherit;font-weight:600}',
    'button:disabled{opacity:.6;cursor:default}nav button{flex:1;font-size:14px;min-height:41px;border-radius:10px;padding:5px 1px}',
    'nav [aria-pressed=true]{background:var(--box);box-shadow:0 1px 4px #0a3e1c1a;color:var(--green)}',
    'label{display:block;font-size:14px;margin-top:17px;font-weight:560}input:not([type=checkbox]),select{font:inherit;font-size:16px;color:inherit;display:block;background:var(--box);width:100%;border:1px solid var(--line);border-radius:11px;padding:11px;margin-top:6px}',
    ':focus-visible{outline:2px solid var(--green);outline-offset:2px}#address,#chosen{direction:ltr;unicode-bidi:isolate}#password{padding-right:59px}',
    'fieldset{margin:0;border:0;padding:0;min-width:0}.secret{position:relative}#eye{position:absolute;right:0;top:0;bottom:0;font-size:13px;padding:0 13px;color:var(--green)}',
    '.check{display:flex;align-items:flex-start;gap:9px;margin-top:18px}input[type=checkbox]{width:18px;height:18px;flex:none;accent-color:#207b4b;margin:2px 0}',
    '.check p{font-weight:400;margin-top:1px}#http,#error{color:var(--warn)}#error:not(:empty){margin-top:16px;font-size:14px}',
    '#submit{width:100%;color:#fff;background:#187047;min-height:48px;border-radius:12px;margin-top:20px;font-size:16px}#back{padding:0;color:var(--green);min-height:40px}',
    '#policy{margin:20px 0}#policy h2{font-size:18px;margin-bottom:8px}#policy p{font-size:15px}',
    '#policy button{display:block;width:100%;border-radius:12px;min-height:48px;margin-top:12px;background:var(--tab)}',
    '#policy #original{background:#187047;color:white;margin-top:24px}',
    'footer{display:flex;align-items:center;justify-content:center;gap:7px;color:var(--soft);font-size:12px;text-align:center;margin:15px 0}',
    '[hidden]{display:none!important}@media(max-height:550px){main{padding-top:12px}header{margin-bottom:10px}label{margin-top:11px}}',
    '</style>',
    '<main><header><svg viewBox="0 0 48 48" width="44" height="44" aria-hidden="true">',
    '<rect x="6" y="6" width="36" height="36" rx="7" transform="rotate(45 24 24)" fill="#479B45"/>',
    '<path d="M19 14L34 24L19 34Z" fill="#fff"/></svg><div><h1>连接 Emby</h1><p>在 Coda 里听音乐和视频</p></div></header>',
    '<form autocomplete="off"><fieldset id="fields" disabled>',
    '<nav><button id="manual" type="button">服务器账号</button><button id="connect" type="button">Emby Connect</button></nav>',
    '<div id="local"><label for="address">服务器地址</label>',
    '<input id="address" inputmode="url" autocapitalize="none" spellcheck="false" maxlength="2048" placeholder="https://nas.example:8920/sub">',
    '<p>支持端口和反向代理子路径，请省略 /web。</p></div>',
    '<div id="picker" hidden><button id="back" type="button">‹ 返回 Connect 登录</button>',
    '<label for="server">选择服务器和连接地址</label><select id="server"></select><p id="chosen"></p></div>',
    '<div id="credentials"><label for="name" id="username"></label>',
    '<input id="name" required maxlength="256" autocapitalize="none" spellcheck="false" autocomplete="off">',
    '<label for="password" id="passwordLabel"></label><div class="secret">',
    '<input id="password" type="password" maxlength="1024" autocomplete="off" spellcheck="false">',
    '<button id="eye" type="button" aria-label="显示或隐藏密码">显示</button></div></div>',
    '<label class="check" id="http" hidden><input id="allow" type="checkbox"><span>我信任此网络，允许通过 HTTP 明文传输凭证和媒体。</span></label>',
    '<label class="check" id="video"><input type="checkbox" id="audio"><span>听视频时只传音频',
    '<p>默认直出可能传输完整视频。只传音频可省流量，但依赖服务器转码，可能无法播放或拖动。</p>',
    '<p id="appleHint" hidden>iOS 和 macOS 优先选首轨为 AAC 的 MP4。无法转码时会尝试其他原片，能否播放取决于系统解码能力。</p></span></label>',
    '<div id="transport" hidden><label for="read">原片读取方式</label><select id="read" aria-describedby="readHint">',
    '<option value="auto">自动（参考码率和延迟）</option><option value="continuous">连续读取</option>',
    '<option value="ranges">分段读取</option></select>',
    '<p id="readHint">频繁缓冲时试连续读取。起播超时时试分段读取。</p>',
    '<details id="nodeBox" style="margin-top:12px;font-size:14px"><summary>减少播放跳转（实验）</summary>',
    '<label for="node">信任的 HTTPS 播放节点（可选）</label>',
    '<input id="node" dir="ltr" maxlength="253" autocapitalize="none" spellcheck="false" placeholder="edge.example.com">',
    '<p>仅当服务器跳转到同级域名时使用。可填完整节点域名或 *.example.com。节点会收到含会话令牌的播放地址。不确定请留空。</p></details></div>',
    '<p id="trust">只连接可信服务。播放地址可能包含会话令牌，并按服务器指示跳转到媒体节点。</p>',
    '<p id="error" role="alert"></p><button id="submit" type="submit"></button>',
    '</fieldset></form><section id="policy" hidden aria-labelledby="policyTitle">',
    '<h2 id="policyTitle">此账号不允许音频转码</h2>',
    '<p>听视频需要接收原片，流量可能与观看视频相同。保留「只传音频」仍可听音乐，但这个账号无法听视频。</p>',
    '<button type="button" id="original">使用原片听视频</button>',
    '<button type="button" id="keep">保留只传音频</button></section><footer id="hint"></footer></main>'
  ].join('');

  const el = id => document.getElementById(id);
  const form = document.querySelector('form');
  let mode = 'manual', waiting, closed = false, android = false;
  let servers = [];

  function resetSecret() {
    el('password').type = 'password';
    el('password').value = '';
    el('eye').textContent = '显示';
  }

  function updateTransport() {
    el('transport').hidden = !android || mode === 'connect' || !el('http').hidden || el('audio').checked;
  }

  function updateAddress() {
    const address = mode === 'choose' ? servers[el('server').selectedIndex]?.address || '' :
      mode === 'manual' ? el('address').value.trim() : '';
    el('chosen').textContent = mode === 'choose' ? address : '';
    const insecure = /^http:/i.test(address);
    el('node').value = '';
    el('nodeBox').open = false;
    el('trust').hidden = mode === 'connect';
    el('http').hidden = !insecure;
    el('allow').required = insecure;
    el('allow').checked = false;
    updateTransport();
  }

  function change(next) {
    if (next !== mode) {
      resetSecret();
      el('name').value = '';
    }
    mode = next;
    const manual = mode === 'manual', connect = mode === 'connect', choose = mode === 'choose';
    el('error').textContent = '';
    document.querySelector('nav').hidden = choose;
    el('manual').setAttribute('aria-pressed', String(manual));
    el('connect').setAttribute('aria-pressed', String(connect));
    el('local').hidden = !manual;
    el('address').required = manual;
    el('picker').hidden = !choose;
    el('credentials').hidden = choose;
    el('name').required = !choose;
    el('password').required = connect;
    el('username').textContent = connect ? 'Connect 用户名或邮箱' : '用户名';
    el('passwordLabel').textContent = connect ? 'Connect 密码' : '密码（无密码可留空）';
    el('video').hidden = connect;
    el('submit').textContent = connect ? '获取服务器列表' : '连接服务器';
    el('hint').textContent = connect ? '凭证仅发送到 connect.emby.media' :
      '只读访问媒体库 · 插件不保存密码';
    updateAddress();
  }

  function finish(action) {
    if (!waiting) return;
    const done = waiting;
    waiting = null;
    resetSecret();
    el('fields').disabled = true;
    el('submit').textContent = '正在连接…';
    done(action);
  }

  function waitForAction() {
    return new Promise(resolve => {
      const timer = setTimeout(() => finish(null), 220000);
      waiting = value => { clearTimeout(timer); resolve(value); };
    });
  }

  el('original').onclick = () => finish('auto');
  el('keep').onclick = () => finish('audio');
  el('manual').onclick = () => change('manual');
  el('connect').onclick = () => change('connect');
  el('back').onclick = () => finish({ mode: 'back' });
  el('address').oninput = updateAddress;
  el('server').onchange = updateAddress;
  el('audio').onchange = updateTransport;
  el('eye').onclick = () => {
    const hide = el('password').type === 'text';
    el('password').type = hide ? 'password' : 'text';
    el('eye').textContent = hide ? '显示' : '隐藏';
  };
  form.onsubmit = event => {
    event.preventDefault();
    if (mode !== 'choose' && !el('name').value.trim()) {
      el('name').focus();
      return;
    }
    finish({
      mode, address: el('address').value.trim(), name: el('name').value.trim(),
      password: el('password').value, index: el('server').selectedIndex,
      allowHttp: el('allow').checked, audioOnly: el('audio').checked,
      videoRead: el('transport').hidden ? 'auto' : el('read').value,
      videoNode: el('transport').hidden ? '' : el('node').value.trim()
    });
  };
  window.addEventListener('coda:dismiss', () => { closed = true; finish(null); });
  change(mode);
  window.embyLogin = {
    dismissed: () => closed,
    videoChoice() {
      if (closed) return null;
      form.hidden = true;
      el('policy').hidden = false;
      el('policy').scrollIntoView({ block: 'nearest' });
      return waitForAction();
    },
    next(rows, error, isAndroid, isApple) {
      if (closed) return null;
      android = isAndroid === true;
      el('appleHint').hidden = isApple !== true;
      form.hidden = false;
      el('policy').hidden = true;
      servers = rows;
      const index = el('server').selectedIndex;
      el('server').replaceChildren(...rows.map(row => new Option(row.name + ' · ' + row.address)));
      if (index >= 0 && index < rows.length) el('server').selectedIndex = index;
      change(rows.length ? 'choose' : mode === 'choose' ? 'connect' : mode);
      el('fields').disabled = false;
      el('error').textContent = error;
      if (error) el('error').scrollIntoView({ block: 'nearest' });
      return waitForAction();
    }
  };
})();
