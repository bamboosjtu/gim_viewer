import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, relative } from 'node:path';
import { createRequire } from 'node:module';
import { workspaceTemp } from '../../scripts/with-workspace-temp.mjs';
const require = createRequire(import.meta.url),
  { createCoverageMap } = require('istanbul-lib-coverage');
const desktop = fileURLToPath(new URL('..', import.meta.url)),
  repo = resolve(desktop, '..'),
  temp = workspaceTemp;
if (process.versions.node.split('.')[0] !== '22')
  throw Error(
    'Use Node 22 for comparable V8 coverage gates. Run SDK package and consumer tests on Node 24.',
  );
const env = { ...process.env, TEMP: temp, TMP: temp, TMPDIR: temp };
// Both the standalone SDK runner and the merged host/SDK gate use the same domain floors.
const mergedThresholds = {
  ...JSON.parse(readFileSync(resolve(repo, 'packages/gim-sdk/coverage-policy.json'), 'utf8')),
  powerlineGeometry: JSON.parse(readFileSync(resolve(desktop, 'coverage-policy.json'), 'utf8'))
    .powerlineGeometry.minimum,
};
const configTest = spawnSync(process.execPath, ['--test', 'scripts/check-coverage.test.mjs'], {
  cwd: desktop,
  stdio: 'inherit',
  windowsHide: true,
  env,
});
if (configTest.error) throw configTest.error;
if (configTest.status !== 0) process.exitCode = configTest.status ?? 1;
for (const [cwd, extra] of [
  [resolve(repo, 'packages/gim-sdk'), {}],
  [desktop, { GIM_SDK_COVERAGE_OWNED: '1' }],
]) {
  if (process.exitCode) break;
  const child = spawnSync(
    process.execPath,
    ['node_modules/vitest/vitest.mjs', 'run', '--coverage'],
    { cwd, stdio: 'inherit', windowsHide: true, env: { ...env, ...extra } },
  );
  if (child.error) throw child.error;
  if (child.status !== 0) {
    process.exitCode = child.status ?? 1;
    break;
  }
}
if (!process.exitCode) {
  const combined = createCoverageMap({}),
    scopes = {};
  for (const scope of ['sdk', 'desktop']) {
    const base = resolve(repo, `output/coverage/${scope}`),
      report = JSON.parse(readFileSync(resolve(base, 'coverage-summary.json'), 'utf8'));
    if (!report.total?.lines.total) throw Error(`Empty ${scope} coverage is not a passing gate`);
    scopes[scope] = { files: Object.keys(report).length - 1, ...report.total };
    combined.merge(JSON.parse(readFileSync(resolve(base, 'coverage-final.json'), 'utf8')));
  }
  const summaries = { total: combined.getCoverageSummary().toJSON() },
    groups = {};
  for (const file of combined.files()) {
    const coverage = combined.fileCoverageFor(file),
      path = relative(repo, file).replaceAll('\\', '/');
    summaries[file] = coverage.toSummary().toJSON();
    const group =
      /^packages\/powerline-core\/src\/(towerAssembly|towerTopology|wireGeometry|foundationSelection|preview)\.ts$/.test(
        path,
      )
        ? 'powerlineGeometry'
        : /^packages\/gim-sdk\/src\/([^/]+)\//.exec(path)?.[1];
    if (group && Object.hasOwn(mergedThresholds, group)) {
      groups[group] ??= createCoverageMap({});
      groups[group].addFileCoverage(coverage);
    }
  }
  const gates = {};
  let failed = false;
  for (const [name, minimum] of Object.entries(mergedThresholds)) {
    const summary = groups[name]?.getCoverageSummary().toJSON();
    if (!summary?.lines.total) throw Error(`Missing ${name} implementation coverage`);
    gates[name] = summary;
    for (const [metric, limit] of Object.entries(minimum))
      if (summary[metric].pct < limit) {
        console.error(`${name} ${metric}: ${summary[metric].pct}% < ${limit}%`);
        failed = true;
      }
  }
  writeFileSync(
    resolve(repo, 'output/coverage/coverage-summary.json'),
    JSON.stringify(summaries, null, 2) + '\n',
  );
  const largestModules = Object.entries(summaries)
    .filter(([file]) => file !== 'total')
    .sort(([left, a], [right, b]) => b.lines.total - a.lines.total || left.localeCompare(right))
    .slice(0, 20)
    .map(([file, { lines, functions, branches }]) => ({
      path: relative(repo, file).replaceAll('\\', '/'),
      lines,
      functions,
      branches,
    }));
  writeFileSync(
    resolve(repo, 'output/coverage/summary.json'),
    JSON.stringify({ contract: 'gim-coverage-v1', scopes, gates, largestModules }, null, 2) + '\n',
  );
  if (failed) process.exitCode = 1;
  else
    console.log('SDK and desktop consumer coverage merged; original ownership thresholds passed.');
}
