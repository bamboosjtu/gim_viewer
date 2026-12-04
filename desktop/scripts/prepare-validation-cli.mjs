import { createHash } from 'node:crypto';
// Stage the offline executable and its complete, platform-matched CLI payload for Tauri.
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const desktop = fileURLToPath(new URL('..', import.meta.url));
const packages = resolve(desktop, '../packages'),
  cli = join(packages, 'validate-cli');
const dest = join(desktop, 'src-tauri/validation-cli');
const npm =
  process.env.npm_execpath ??
  (process.platform === 'win32'
    ? join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js')
    : undefined);
function npmRun(cwd, args, env = process.env) {
  execFileSync(npm ? process.execPath : 'npm', npm ? [npm, ...args] : args, {
    cwd,
    env,
    stdio: 'inherit',
    windowsHide: true,
  });
}
for (const [name, dependency] of [
  ['validate-core', 'ajv'],
  ['validate-cli', 'web-ifc'],
  ['gim-sdk', 'earcut'],
  ['powerline-core', '@gim/gim-primitives'],
]) {
  const dir = join(packages, name);
  if (!existsSync(join(dir, 'node_modules', dependency))) npmRun(dir, ['ci']);
}
npmRun(cli, ['run', 'build'], {
  ...process.env,
  VALIDATE_RELEASE: process.argv.includes('--release') ? '1' : '0',
});
mkdirSync(dest, { recursive: true });
const bin = process.platform === 'win32' ? '.exe' : '';
for (const name of ['command.js', 'gim-archive-reader' + bin])
  copyFileSync(join(cli, 'dist', name), join(dest, name));
cpSync(join(cli, 'dist/ifc'), join(dest, 'ifc'), { recursive: true });
copyFileSync(
  join(desktop, 'scripts/plugin-runtime/plugin-runner.cjs'),
  join(dest, 'plugin-runner.cjs'),
);
copyFileSync(process.execPath, join(dest, 'node' + bin));
const nodeHome = dirname(process.execPath);
const license = [
  join(nodeHome, 'LICENSE'),
  resolve(nodeHome, '../LICENSE'),
  resolve(nodeHome, '../share/doc/node/LICENSE'),
].find(existsSync);
if (!license) throw Error('Missing Node.js distribution LICENSE for ' + process.execPath);
copyFileSync(license, join(dest, 'NODE-LICENSE.txt'));
writeFileSync(join(dest, 'package.json'), JSON.stringify({ type: 'module' }));

const runtimeFiles = [
  'node' + bin,
  'command.js',
  'plugin-runner.cjs',
  'package.json',
  'gim-archive-reader' + bin,
  'ifc/web-ifc-api-node.cjs',
  'ifc/web-ifc-node.wasm',
];
const digests = Object.fromEntries(
  runtimeFiles.map((name) => [
    name,
    createHash('sha256')
      .update(readFileSync(join(dest, name)))
      .digest('hex'),
  ]),
);
writeFileSync(join(dest, 'runtime-v1.json'), JSON.stringify(digests));
