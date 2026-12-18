import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { build } from 'esbuild';
import { zipSync } from 'fflate';

const manifest = readFileSync('plugin.json');
const { id, name, author, description, version } = JSON.parse(manifest);
const check = process.argv.includes('--check');
const json = data => Buffer.from(JSON.stringify(data, null, 2) + '\n');

function output(path, bytes) {
  if (!check) writeFileSync(path, bytes);
  else if (!readFileSync(path).equals(bytes)) throw Error(path + ' 已过期，请运行 npm run build');
}

const { outputFiles } = await build({
  entryPoints: { index: 'src/main.js' },
  bundle: true, write: false, format: 'cjs', platform: 'neutral',
  charset: 'utf8', target: 'es2020', outdir: 'dist',
  // The host provides module.exports but no module loader.
  banner: { js: '(function () {' }, footer: { js: '})();' }
});

const file = id + '.codaplugin';
const archive = zipSync({
  'plugin.json': manifest,
  'index.js': outputFiles[0].contents,
  'login.js': readFileSync('src/login.js')
}, { mtime: new Date(2020, 0, 1), level: 9 });
const sha256 = createHash('sha256').update(archive).digest('hex');
const url = 'https://raw.githubusercontent.com/FeoEarth/Codaplugin_emby/v' + version + '/' + file;
const update = { version, url, sha256 };
output(file, archive);
output('index.json', json({ name: 'FeoEarth · Emby', plugins: [{ id, name, author, description, ...update }] }));
output('update.json', json(update));
output('SHA256SUMS', Buffer.from(sha256 + '  ' + file + '\n'));
console.log(file, version, sha256);
