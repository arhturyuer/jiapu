import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, dirname, relative } from 'node:path';
import { createHash } from 'node:crypto';

const root = resolve(import.meta.dirname, '..');
const source = resolve(root, 'miniprogram/utils');
const targets = [resolve(root, 'cloudfunctions/youpuJobs/pdf/shared'), resolve(root, 'cloudfunctions/youpuUserApi/pdf-shared')];
const checking = process.argv.includes('--check');
const files = new Set();
// The PDF runtimes continue to use the unminified layout and its original dependency paths.
const sourceFile = name => name === 'graph-layout.js'
  ? resolve(root, 'assets/graph-browse', name) : resolve(source, name);
function collect(file) {
  const name = relative(source, file);
  if (files.has(name)) return;
  files.add(name);
  const text = readFileSync(sourceFile(name), 'utf8');
  for (const match of text.matchAll(/require\(['"](\.[^'"]+)['"]\)/g)) {
    const dependency = resolve(dirname(file), match[1] + '.js');
    if (!dependency.startsWith(source + '/')) throw new Error('PDF 布局依赖必须位于 utils');
    collect(dependency);
  }
}
collect(resolve(source, 'graph-layout.js'));
collect(resolve(source, 'tree-poster-style.js'));
collect(resolve(source, 'pdf-layout-snapshot.js'));
collect(resolve(source, 'person-profile.js'));
const hashes = {};
for (const name of [...files].sort()) {
  const data = readFileSync(sourceFile(name));
  hashes[name] = createHash('sha256').update(data).digest('hex');
  for (const target of targets) {
    const destination = resolve(target, name);
    if (checking) {
      if (!existsSync(destination) || !data.equals(readFileSync(destination))) throw new Error('PDF 布局打包不同步：' + destination);
    } else {
      mkdirSync(dirname(destination), { recursive: true });
      writeFileSync(destination, data);
    }
  }
}
const personProfile = readFileSync(resolve(source, 'person-profile.js'));
const apiProfile = resolve(root, 'cloudfunctions/youpuUserApi/person-profile.js');
if (checking) { if (!personProfile.equals(readFileSync(apiProfile))) throw new Error('人物字段定义不同步'); }
else writeFileSync(apiProfile, personProfile);
const manifest = JSON.stringify(hashes, null, 2) + '\n';
for (const target of targets) {
  if (checking) {
    if (readFileSync(resolve(target, 'manifest.json'), 'utf8') !== manifest) throw new Error('PDF 布局指纹不同步');
  } else writeFileSync(resolve(target, 'manifest.json'), manifest);
}
for (const name of ['pdf-graph-source.js', 'domain.js', 'person-date.js', 'person-profile.js']) {
  const data = readFileSync(resolve(root, 'cloudfunctions/youpuUserApi', name));
  const destination = resolve(root, 'cloudfunctions/youpuJobs/pdf/source', name);
  if (checking) {
    if (!existsSync(destination) || !data.equals(readFileSync(destination))) throw new Error('PDF 资料投影不同步：' + name);
  } else { mkdirSync(dirname(destination), { recursive: true }); writeFileSync(destination, data); }
}
for (const variant of ['male', 'female', 'neutral']) {
  const name = 'system-avatar-' + variant + '.png';
  const avatar = readFileSync(resolve(root, 'miniprogram/images', name));
  const avatarTarget = resolve(root, 'cloudfunctions/youpuJobs/pdf/assets', name);
  if (checking) {
    if (!existsSync(avatarTarget) || !avatar.equals(readFileSync(avatarTarget))) throw new Error('PDF 系统头像资源不同步：' + name);
  } else { mkdirSync(dirname(avatarTarget), { recursive: true }); writeFileSync(avatarTarget, avatar); }
}
console.log('PDF 布局依赖 ' + files.size + ' 项' + (checking ? '一致' : '已打包'));
