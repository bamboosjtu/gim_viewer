import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const scriptTestFiles =
  '{desktop/scripts,app/scripts,.github/scripts,contracts,packages/gim-sdk,packages/measurement-core,packages/powerline-core,packages/contracts-native,packages/gim-primitives,packages/validate-core/src}/**/*.{test,spec}.{js,mjs,cjs}';

export const typescriptSourceRoots = [
  'desktop/src',
  'desktop/bridge',
  'app/src',
  'packages/gim-sdk/src',
  'packages/measurement-core/src',
  'packages/powerline-core/src',
  'packages/powerline-viewer/src',
  'packages/patrol-core/src',
  'packages/contracts-native/src',
  'packages/plugin-api',
  'packages/plugin-ui',
  'packages/gim-primitives/src',
];
const sourceRoots = [
  'scripts',
  ...typescriptSourceRoots,
  'desktop/scripts',
  'app/scripts',
  '.github/scripts',
  'packages/gim-sdk',
  'packages/measurement-core',
  'packages/powerline-core',
  'packages/validate-core',
  'packages/validate-cli',
  'contracts',
  'app/vite.config.ts',
  'app/vitest.config.ts',
  'desktop/vite.config.ts',
  'packages/patrol-core/workspace-entries.mjs',
];

// Only these pre-existing revisions still need the older async-only lint rules.
// Renaming or editing a file retires its exception. Never exclude it from Prettier.
const legacyRevisions = new Map([
  ['app/src/core/parser.ts', '6cc3adfcfd4181d5691ff0a86c1c9a2d3098d8ee'],
  ['app/src/projects/projectClassification.ts', '54451b1a708e4ac0752699a94bd04bf393481234'],
  ['app/src/projects/semanticLayout.ts', '57cf5dfcde949b4d8afe6a5d0772ee6390443261'],
  ['app/src/projects/viewer/cameraView.ts', 'f2db3f50d8b53cf2df1bb11f5ab432fafbdab6c7'],
  ['app/src/spike/devProbe.ts', '86616a5028dbf55b8104618637809892eed84e5f'],
  ['app/src/spike/devProbeInput.ts', '358f4da4cc94257b47b849eb937ca554a80bae35'],
  ['app/src/spike/ifcDirectProbe.ts', 'f1456806de433208e44993cdf0250ad54fe801a2'],
  ['app/src/spike/ifcDirectWorker.ts', '39554fe545a9c66d18ed0ccefc1acb36fa073b88'],
  ['app/src/spike/probe.ts', '77d373221b5b651381c0ed54bde9df708c722c3f'],
  ['app/src/spike/probeDevAsset.ts', 'e5efedae03cf41747e50f1429f89e82058ffe9fa'],
  ['app/src/ui/icons.ts', 'fe912fa107c46d5531480fc8a7934cb3ae05b222'],
  ['app/src/ui/virtual-tree.ts', '9b1e4a464b344b40f57a9aadfac37bf84b153cdb'],
  ['desktop/bridge/byteFile.ts', 'cade2a6e3a14f6c6ea2980aa0430a78afba47c97'],
  ['desktop/bridge/ifcLodCache.ts', 'baa9c01da6714397e7379a6d9007aa8eb306598b'],
  ['desktop/src/gim/connectionEndpoints.ts', '30ca09f91bcb5f07a554172479909a03bf4e307e'],
  ['desktop/src/gim/gimExtractor.ts', 'ae7794b8dc1dcfa019e0b00de1154fffa85be791'],
  ['desktop/src/measurement/capabilityWorker.ts', '1fbcb1597670909063d81c4ff43f14f23bdcf3b0'],
  [
    'desktop/src/measurement/ifcConnectionVerification.ts',
    '2be8ed750abe417d1a01c3013687d486ee83f1cd',
  ],
  ['desktop/src/measurement/runtime.ts', '62b9438306d74a740c0fc9a21ae26f0066714ba1'],
  ['desktop/src/measurement/workerProbe.ts', '23a35e333070bf8dcc2d2eee8db753695bd4900a'],
  ['desktop/src/ui/browserGimChooser.ts', 'f3ec977af3b50bee068b390e5276e96f56f69d47'],
  ['desktop/src/ui/loadingView.ts', '1aa8640caf44856f16eff7e1ae3ab374cb9f1c66'],
  ['desktop/src/viewer/gpuTimer.ts', '1eace19c9b880d9c5bca38c778037ec52843ef01'],
  ['desktop/src/viewer/ifcEarlyConnection.ts', '524a3c872079ec5415f0b1b24598b2d9737523ae'],
  ['desktop/src/viewer/renderMeasurement.ts', 'e63c6b229e695bdd785fcf0098acec90bb983b85'],
  ['desktop/src/viewer/wasmAssets.ts', '6b64fe886eab3b0787a8890496e76039169d75ef'],
  ['packages/measurement-core/src/memory.ts', '4616234fab519c9575f10c44d470405ff8e18b77'],
]);

function productionFile(path) {
  return (
    /\.[cm]?[jt]s$/.test(path) &&
    !/\.(?:test|spec)\.[cm]?[jt]s$/.test(path) &&
    !/(?:^|\/)(?:__tests__|tests|__fixtures__|dist|node_modules)\//.test(path) &&
    !path.startsWith('contracts/generated/') &&
    path !== 'packages/contracts-native/src/generated/nativeContracts.ts'
  );
}

function gitPaths(cwd, ...args) {
  return execFileSync('git', [...args, '-z', '--', ...sourceRoots], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  })
    .split('\0')
    .filter(Boolean);
}

/** Worktree edits have no new index blob yet. Use the same base as CI for those. */
export function moduleScope(cwd, base = 'HEAD', legacy = legacyRevisions) {
  if (base !== 'HEAD' && !/^[a-f0-9]{40}$/.test(base))
    throw Error('GIM_FORMAT_BASE must be a Git commit SHA');
  const changed = new Set(
    gitPaths(cwd, 'diff', '--name-only', '--no-renames', '--no-ext-diff', base),
  );
  const format = new Set(),
    strict = new Set();
  for (const entry of gitPaths(
    cwd,
    'ls-files',
    '--stage',
    '--cached',
    '--others',
    '--exclude-standard',
  )) {
    // Tracked records have a mode, blob ID and stage; untracked records are bare paths.
    const tracked = /^(\d{6}) ([a-f0-9]+) [0-3]\t/.exec(entry);
    const path = entry.slice(tracked?.[0].length ?? 0);
    if (!productionFile(path) || !existsSync(resolve(cwd, path))) continue;
    const module = path.startsWith('desktop/') ? path.slice(8) : '../' + path;
    format.add(module);
    if (!tracked || changed.has(path) || legacy.get(path) !== tracked[2]) strict.add(module);
  }
  return { format: [...format].sort(), strict: [...strict].sort() };
}

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
export const { format: formattedArchitectureModules, strict: architectureModules } = moduleScope(
  repoRoot,
  process.env.GIM_FORMAT_BASE,
);

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const mode = process.argv.includes('--write') ? '--write' : '--check';
  // Keep Windows process arguments comfortably below CreateProcessW's command-line limit.
  for (let start = 0; start < formattedArchitectureModules.length; start += 160) {
    const child = spawnSync(
      process.execPath,
      [
        'node_modules/prettier/bin/prettier.cjs',
        mode,
        ...formattedArchitectureModules.slice(start, start + 160),
      ],
      { stdio: 'inherit', windowsHide: true, env: process.env },
    );
    if (child.error) throw child.error;
    if (child.status !== 0) {
      process.exitCode = child.status ?? 1;
      break;
    }
  }
}
