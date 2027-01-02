import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { workspaceTemp } from '../../scripts/with-workspace-temp.mjs';
import { formattedArchitectureModules, moduleScope } from './format-architecture.mjs';
import { trackedRustSources } from './check-rust.mjs';

function gitFixture(autocrlf = 'true') {
  const folder = mkdtempSync(join(workspaceTemp, 'windows-format-'));
  const git = (...args) => {
    const result = spawnSync('git', ['-c', `core.autocrlf=${autocrlf}`, ...args], {
      cwd: folder,
      encoding: 'utf8',
      windowsHide: true,
      env: process.env,
    });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const template = join(folder, 'empty-template');
  mkdirSync(template);
  git('init', '--quiet', '--template=' + template);
  return { folder, git };
}

function save(folder, path, source = 'export const value = 1;\r\n') {
  const file = join(folder, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, source);
}
function commitAll(git, message) {
  git('add', '--', '.');
  git(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    'commit',
    '-qm',
    message,
  );
  return git('rev-parse', 'HEAD');
}

test('production sources automatically join both checks and stay covered after the next commit', () => {
  const { folder, git } = gitFixture('false');
  save(folder, 'desktop/src/old.ts');
  save(folder, 'packages/gim-sdk/src/retired.ts');
  const base = commitAll(git, 'base');
  git('mv', 'desktop/src/old.ts', 'desktop/src/新文件.ts');
  git('rm', '-q', 'packages/gim-sdk/src/retired.ts');
  for (const path of [
    'desktop/bridge/entry.ts',
    'app/src/new.ts',
    'packages/validate-cli/src/parser.js',
    '.github/scripts/new-check.mjs',
    'scripts/root.mjs',
    'packages/powerline-core/src/new.mts',
    'desktop/src/adapter.test.ts',
    'desktop/bridge/__tests__/helper.ts',
    'app/src/tests/mock.ts',
    'packages/gim-sdk/src/__fixtures__/input.ts',
    'app/scripts/example.spec.mjs',
    'packages/validate-cli/dist/command.js',
    'contracts/generated/native.ts',
    'packages/contracts-native/src/generated/nativeContracts.ts',
    'outside/other.ts',
    'crates/example/src/lib.rs',
  ])
    save(folder, path);
  commitAll(git, 'changed');
  save(folder, 'packages/gim-sdk/src/untracked.ts');
  const expected = [
    'bridge/entry.ts',
    'src/新文件.ts',
    '../app/src/new.ts',
    '../packages/gim-sdk/src/untracked.ts',
    '../packages/validate-cli/src/parser.js',
    '../.github/scripts/new-check.mjs',
    '../scripts/root.mjs',
    '../packages/powerline-core/src/new.mts',
  ].sort();
  for (const ref of [base, 'HEAD']) {
    const scope = moduleScope(folder, ref);
    assert.deepEqual(scope.format, expected);
    assert.deepEqual(scope.strict, expected);
  }
  unlinkSync(join(folder, 'app/src/new.ts'));
  assert.ok(!moduleScope(folder).format.includes('../app/src/new.ts'));
  assert.throws(() => moduleScope(folder, '--staged'), /Git commit SHA/);
  assert.deepEqual(trackedRustSources(folder), ['crates/example/src/lib.rs']);
});

test('a legacy exception covers just its original revision, including before staging', () => {
  const { folder, git } = gitFixture('false');
  const path = 'desktop/src/existing.ts';
  save(folder, path, 'export const value = 0;\n');
  const base = commitAll(git, 'original');
  const legacy = new Map([[path, git('rev-parse', base + ':' + path)]]);
  const scope = (ref) => moduleScope(folder, ref, legacy);
  assert.deepEqual(scope().format, ['src/existing.ts']);
  assert.deepEqual(scope().strict, []);
  save(folder, path);
  assert.deepEqual(scope().strict, ['src/existing.ts']);
  git('add', '--', path);
  assert.deepEqual(scope().strict, ['src/existing.ts']);
  commitAll(git, 'adopted');
  assert.deepEqual(scope().strict, ['src/existing.ts']);
  assert.deepEqual(scope(base).strict, ['src/existing.ts']);
});

test('Windows CI fetches the exact previous push tip after an amend', () => {
  const origin = gitFixture('false'),
    checkout = gitFixture('false');
  const path = 'desktop/src/entry.ts';
  mkdirSync(dirname(join(origin.folder, path)), { recursive: true });
  const commit = (...args) =>
    origin.git(
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      'commit',
      ...args,
    );
  writeFileSync(join(origin.folder, path), 'export const revision = 1;\n');
  origin.git('add', '--', path);
  commit('-qm', 'before');
  const before = origin.git('rev-parse', 'HEAD');
  writeFileSync(join(origin.folder, path), 'export const revision = 2;\n');
  origin.git('add', '--', path);
  commit('--amend', '-qm', 'after');
  origin.git('config', 'uploadpack.allowAnySHA1InWant', 'true');
  checkout.git('remote', 'add', 'origin', pathToFileURL(origin.folder).href);
  checkout.git('fetch', '--depth=1', 'origin', 'HEAD');
  checkout.git('checkout', '--detach', 'FETCH_HEAD');
  assert.notEqual(
    spawnSync('git', ['cat-file', '-e', `${before}^{commit}`], { cwd: checkout.folder }).status,
    0,
  );

  const workflow = readFileSync(resolve('../.github/workflows/windows-ci.yml'), 'utf8').replace(
    /\r\n/g,
    '\n',
  );
  const step = workflow
    .split('      - name: Resolve incremental gate base\n')[1]
    ?.split('\n      - name:')[0];
  const body = step
    ?.split('        run: |\n')[1]
    ?.trimEnd()
    .split('\n')
    .map((line) => line.slice(10))
    .join('\n');
  assert.ok(body);
  const envFile = join(checkout.folder, 'actions.env');
  const run = spawnSync('pwsh', ['-NoProfile', '-Command', body], {
    cwd: checkout.folder,
    encoding: 'utf8',
    windowsHide: true,
    env: {
      ...process.env,
      GITHUB_EVENT_NAME: 'push',
      EVENT_BASE: before,
      GITHUB_ENV: envFile,
    },
  });
  assert.equal(run.status, 0, run.stderr || String(run.error));
  assert.equal(readFileSync(envFile, 'utf8').trim(), `GIM_FORMAT_BASE=${before}`);
  assert.deepEqual(moduleScope(checkout.folder, before).strict, ['src/entry.ts']);
});

test('Git and Prettier agree on CRLF, with explicit build-tool exceptions', async () => {
  const { folder, git } = gitFixture();
  writeFileSync(join(folder, '.gitattributes'), readFileSync(resolve('../.gitattributes')));
  writeFileSync(join(folder, '.editorconfig'), readFileSync(resolve('../.editorconfig')));
  mkdirSync(join(folder, 'desktop'));
  writeFileSync(
    join(folder, 'desktop/.prettierrc.json'),
    readFileSync(resolve('.prettierrc.json')),
  );
  const paths = formattedArchitectureModules.map((path) =>
    path.startsWith('../') ? path.slice(3) : 'desktop/' + path,
  );
  const lf = new Map([
    ['desktop/src-tauri/Cargo.toml', '[package]\nname = "fixture"\n'],
    ['app/src-tauri/gen/android/gradlew', '#!/bin/sh\nexit 0\n'],
  ]);
  const crlf = new Map([
    ...paths.map((path) => [path, 'export const value = 1;\n']),
    ['tools/example.ps1', 'Write-Output "ok"\n'],
    ['tools/gim_blender/engine/snapshot/example.ts', 'export const value = 1;\n'],
  ]);
  const binary = Buffer.from([0, 13, 10, 255]);
  const fixtures = new Map([...crlf, ...lf, ['fixture.bin', binary]]);
  for (const [path, content] of fixtures) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), content);
  }
  git('add', '--', '.');
  for (const path of fixtures.keys()) {
    const target = resolve(folder, path);
    assert.ok(target.startsWith(folder + sep));
    unlinkSync(target);
  }
  git('checkout-index', '--all', '--force');
  for (const [path, content] of crlf)
    assert.equal(readFileSync(join(folder, path), 'utf8'), content.replaceAll('\n', '\r\n'), path);
  for (const [path, content] of lf)
    assert.equal(readFileSync(join(folder, path), 'utf8'), content, path);
  assert.deepEqual(readFileSync(join(folder, 'fixture.bin')), binary);

  const prettier = await import('prettier');
  for (const path of ['desktop/src/app/state.ts', 'packages/gim-sdk/src/shared/designation.ts']) {
    const filepath = join(folder, path);
    const config = await prettier.resolveConfig(filepath, { editorconfig: true });
    assert.equal(
      await prettier.check(readFileSync(filepath, 'utf8'), { ...config, filepath }),
      true,
      path,
    );
  }
});

test('adopted modules enforce type-checked rules and route logs through the shared logger', async () => {
  const { ESLint } = await import('eslint');
  const { architectureModules } = await import('./format-architecture.mjs');
  // lintText probes an in-memory edit to a real module. The single-run
  // parser can reuse the on-disk AST on its first call under CI=true.
  const eslint = new ESLint({
    cwd: resolve('..'),
    overrideConfig: {
      languageOptions: { parserOptions: { disallowAutomaticSingleRunInference: true } },
    },
  });
  const [result] = await eslint.lintText(
    'export function publish(input) { const { timer, ...record } = input; const unused = 1; return record; }',
    { filePath: resolve('scripts/benchmarks/artifacts.mjs') },
  );
  const unused = result.messages.filter((m) => m.ruleId === 'no-unused-vars');
  assert.equal(unused.length, 1);
  assert.match(unused[0].message, /'unused'/);
  for (const pattern of architectureModules) {
    const path = pattern.startsWith('../') ? pattern.slice(3) : 'desktop/' + pattern;
    const config = await eslint.calculateConfigForFile(path);
    assert.equal(config.rules['@typescript-eslint/no-floating-promises'][0], 2, path);
    if (/\.[cm]?js$/.test(path)) {
      assert.equal(config.rules['no-unreachable'][0], 2, path);
      continue;
    }
    assert.equal(config.rules['@typescript-eslint/no-unsafe-assignment'][0], 2, path);
    if (path !== 'desktop/src/utils/logger.ts')
      assert.equal(config.rules['no-console'][0], 2, path);
  }
  for (const path of [
    'app/src/native/__tests__/importSession.test.ts',
    'packages/powerline-core/src/__tests__/preview.test.ts',
    'packages/measurement-core/src/__tests__/measurementContracts.test.ts',
    'desktop/scripts/format-architecture.test.mjs',
  ]) {
    const config = await eslint.calculateConfigForFile(path);
    assert.equal(config.rules['@typescript-eslint/no-floating-promises'][0], 2, path);
    assert.equal(config.rules['@typescript-eslint/no-unsafe-assignment'], undefined, path);
  }
});
