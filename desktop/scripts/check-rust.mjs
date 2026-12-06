import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const rustRoots = ['desktop/src-tauri', 'app/src-tauri', 'crates'];

export function trackedRustSources(cwd) {
  return execFileSync('git', ['ls-files', '-z', '--', ...rustRoots], { cwd, encoding: 'utf8' })
    .split('\0')
    .filter((path) => path.endsWith('.rs') && !path.includes('/src/generated/'));
}

function run(command, args) {
  const child = spawnSync(command, args, { cwd: root, stdio: 'inherit', windowsHide: true });
  if (child.error) throw child.error;
  if (child.status !== 0) process.exit(child.status ?? 1);
}

function checkRust() {
  run('rustfmt', ['--version']);
  run('cargo', ['clippy', '--version']);
  const files = trackedRustSources(root);
  if (files.length) {
    run('rustfmt', ['--edition', '2021', '--config', 'skip_children=true', '--check', ...files]);
  } else {
    throw Error('No tracked Rust sources found.');
  }
  const targets = [
    ['crates/gim-archive-reader/Cargo.toml', '--all-features'],
    ['crates/gim-native-core/Cargo.toml', '--all-features'],
    ['desktop/src-tauri/Cargo.toml', '--all-features'],
    ['app/src-tauri/Cargo.toml', '--all-features'],
    ['app/src-tauri/Cargo.toml', '-p', 'tauri-plugin-gim-import'],
  ];
  for (const [manifest, ...selection] of targets) {
    run('cargo', [
      'clippy',
      '--manifest-path',
      manifest,
      ...selection,
      '--locked',
      '--all-targets',
      '--',
      '-D',
      'clippy::correctness',
      '-D',
      'clippy::suspicious',
      // Historical spacing stays visible in Clippy and is gated by rustfmt
      // as the affected files are changed.
      '-W',
      'clippy::empty_line_after_doc_comments',
      '-W',
      'clippy::empty_line_after_outer_attr',
    ]);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) checkRust();
