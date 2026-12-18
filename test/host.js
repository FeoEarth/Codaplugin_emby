import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { unzipSync, strFromU8 } from 'fflate';

export const archive = readFileSync('emby.codaplugin');
export const files = unzipSync(archive);
export const manifest = JSON.parse(strFromU8(files['plugin.json']));
export const script = strFromU8(files['index.js']);
export const loginScript = strFromU8(files['login.js']);
export const hash = input => createHash('sha256').update(input).digest('hex');
export const user = { mode: 'manual', address: 'https://music.test:8920/proxy/', name: 'Listener', password: ' p&+ 密码 ' };
export const info = { Id: 'server1', ServerName: 'Test server' };
export const authenticated = { ServerId: 'server1', AccessToken: 'sample+token=', User: { Id: '001', Name: 'Listener' } };
export const song = { Id: '4', Type: 'Audio', Name: 'Track', AlbumId: '3', Album: 'Album', ArtistItems: [{ Id: '2', Name: 'Singer' }],
  AlbumPrimaryImageTag: 'a123', RunTimeTicks: 1220000000 };
export const video = { Id: '5', Type: 'Episode', MediaType: 'Video', Name: 'Episode 1', SeriesName: 'Test', RunTimeTicks: 1200000000 };
export const trackInfo = (container, codec = container, extra = {}) => ({
  PlaySessionId: 'play123', MediaSources: [{ Container: container, Id: 'mediasource_4', Size: 9000000, Protocol: 'File',
    MediaStreams: [{ Type: 'Audio', Index: 0, Codec: codec, BitRate: 192000 }], ...extra }]
});
export const result = Items => ({ Items, TotalRecordCount: Items.length });
export function standard(url) {
  if (url.pathname.endsWith('/System/Info/Public')) return info;
  if (url.pathname.endsWith('/Users/AuthenticateByName')) return authenticated;
  if (url.pathname.endsWith('/Users/001')) return authenticated.User;
  if (url.pathname.endsWith('/Sessions/Logout')) return 204;
  if (url.pathname.endsWith('/PlaybackInfo')) return trackInfo('flac');
  if (url.pathname.endsWith('/Items')) return result([song]);
  throw Error('unexpected path ' + url.pathname);
}

export function host(handler = standard, actions = [user], platform = 'android') {
  const requests = [], forms = [], pages = [];
  let registered;
  const coda = {
    plugin: manifest, device: { deviceId: 'installation', platform },
    crypto: { sha256: hash, randomBytes },
    codec: { hex: { encode: bytes => bytes.toString('hex') } },
    sources: {
      error: (code, message) => Object.assign(new Error(message), { code }),
      register(def) { registered = def; }
    },
    net: {
      async fetch(raw, init) {
        const url = new URL(raw);
        requests.push({ url, init });
        const data = await handler(url, init);
        if (data instanceof Response) return data;
        const status = typeof data === 'number' ? data : 200;
        return { ok: status < 300, status, json: async () => data };
      }
    },
    ui: {
      async openPage({ url }) {
        const page = {
          url, runScript: async name => { page.file = name; },
          show: async () => { page.visible = true; },
          evaluate: async (command, values) => {
            if (command.includes('document.contentType')) return values.expected === url;
            if (command.includes('dismissed')) return false;
            forms.push(values);
            return structuredClone(actions.shift() || null);
          },
          close: async () => { page.closed = true; }
        };
        pages.push(page);
        return page;
      }
    }
  };
  const module = { exports: {} };
  vm.runInNewContext(script, { module, URL, URLSearchParams });
  const dispose = module.exports.activate(coda);
  const caps = registered.capabilities;
  return { ...caps, auth: caps['auth@1'], audio: caps['playback.audio@1'], search: caps['search@1'],
    catalog: caps['catalog@1'], library: caps['library@1'], forms, pages, registered, requests, dispose };
}
