import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../..', import.meta.url));
const git = (...args) =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
const base = process.env.GIM_FORMAT_BASE || 'HEAD';
if (base !== 'HEAD' && !/^[a-f0-9]{40}$/.test(base)) throw Error('Expected a commit SHA');
const branch = new Set([
  ts.SyntaxKind.IfStatement,
  ts.SyntaxKind.ConditionalExpression,
  ts.SyntaxKind.CaseClause,
  ts.SyntaxKind.CatchClause,
  ts.SyntaxKind.ForStatement,
  ts.SyntaxKind.ForOfStatement,
  ts.SyntaxKind.ForInStatement,
  ts.SyntaxKind.WhileStatement,
  ts.SyntaxKind.DoStatement,
]);
// Compare syntax trees so a formatting-only edit does not re-report historical functions.
function functionTokens(fn, ast) {
  const tokens = [];
  function visit(node) {
    if (node.kind === ts.SyntaxKind.SemicolonToken || node.kind === ts.SyntaxKind.CommaToken)
      return;
    tokens.push(node.kind);
    const children = node.getChildren(ast);
    if (children.length) children.forEach(visit);
    else tokens.push(ts.isStringLiteralLike(node) ? node.text : node.getText(ast));
    tokens.push(-1);
  }
  visit(fn);
  return JSON.stringify(tokens);
}
function functions(path, text) {
  const ast = ts.createSourceFile(path, text.replace(/\r\n/g, '\n'), ts.ScriptTarget.Latest, true),
    out = [];
  const ordinals = new Map();
  function visit(node, owner = '') {
    if (ts.isClassDeclaration(node)) owner += '/' + (node.name?.text ?? '<class>');
    if (ts.isFunctionLike(node) && node.body) {
      let branches = 0;
      function count(n) {
        if (n !== node && ts.isFunctionLike(n)) return;
        if (branch.has(n.kind)) branches++;
        ts.forEachChild(n, count);
      }
      count(node);
      const start = ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1;
      const lines = ast.getLineAndCharacterOfPosition(node.end).line - start + 2;
      const name = node.name?.getText(ast) ?? node.parent?.name?.getText(ast) ?? '<callback>';
      const scope = owner + '/' + name;
      const ordinal = ordinals.get(scope) ?? 0;
      ordinals.set(scope, ordinal + 1);
      owner = scope + '#' + ordinal;
      out.push({
        key: owner,
        body: lines > 80 || branches > 12 ? functionTokens(node, ast) : undefined,
        line: start,
        lines,
        branches,
        name,
      });
    }
    ts.forEachChild(node, (child) => visit(child, owner));
  }
  visit(ast);
  return out;
}
export function regressions(file, before, after) {
  const budgets = new Map(functions(file, before).map((fn) => [fn.key, fn]));
  return functions(file, after).filter((fn) => {
    if (fn.lines <= 80 && fn.branches <= 12) return false;
    const previous = budgets.get(fn.key);
    if (previous?.body === fn.body) return false;
    return (
      fn.lines > Math.max(80, previous?.lines ?? 0) ||
      fn.branches > Math.max(12, previous?.branches ?? 0)
    );
  });
}

const DEBT_BUDGET = 321;
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const roots = ['desktop/src', 'app/src', 'packages'];
  if (process.argv.includes('--check-debt')) {
    const tracked = git(
      'ls-files',
      '--cached',
      '--others',
      '--exclude-standard',
      '-z',
      '--',
      ...roots,
    )
      .split('\0')
      .filter(
        (file) => /\.[jt]s$/.test(file) && !file.includes('/__tests__/') && !file.endsWith('.d.ts'),
      );
    let count = 0;
    for (const file of tracked) {
      if (!existsSync(resolve(root, file))) continue;
      for (const fn of functions(file, readFileSync(resolve(root, file), 'utf8')))
        if (fn.lines > 80 || fn.branches > 12) count++;
    }
    if (count > DEBT_BUDGET) {
      console.error(
        `Function size debt grew to ${count}; the ratchet budget is ${DEBT_BUDGET} (only down).`,
      );
      process.exitCode = 1;
    } else console.log(`Function size debt: ${count}/${DEBT_BUDGET}`);
    process.exit();
  }
  if (process.argv.includes('--list-debt')) {
    const tracked = git(
      'ls-files',
      '--cached',
      '--others',
      '--exclude-standard',
      '-z',
      '--',
      ...roots,
    )
      .split('\0')
      .filter(
        (file) => /\.[jt]s$/.test(file) && !file.includes('/__tests__/') && !file.endsWith('.d.ts'),
      );
    for (const file of tracked) {
      if (!existsSync(resolve(root, file))) continue;
      for (const fn of functions(file, readFileSync(resolve(root, file), 'utf8')))
        if (fn.lines > 80 || fn.branches > 12)
          console.log(
            file +
              ':' +
              fn.line +
              ' ' +
              fn.key +
              ' (' +
              fn.lines +
              ' lines, ' +
              fn.branches +
              ' branches)',
          );
    }
    process.exit(0);
  }
  const changed = new Set([
    ...git(
      'diff',
      '--name-only',
      '--diff-filter=AM',
      '--no-renames',
      '-z',
      base,
      '--',
      ...roots,
    ).split('\0'),
    ...git('ls-files', '--others', '--exclude-standard', '-z', '--', ...roots).split('\0'),
  ]);
  const existing = new Set(
    git('ls-tree', '-r', '--name-only', '-z', base, '--', ...roots).split('\0'),
  );
  for (const file of changed) {
    if (!/\.[jt]s$/.test(file) || file.includes('/__tests__/') || file.endsWith('.d.ts')) continue;
    const before = existing.has(file) ? git('show', base + ':' + file) : '';
    for (const fn of regressions(file, before, readFileSync(resolve(root, file), 'utf8'))) {
      console.error(
        file +
          ':' +
          fn.line +
          ' ' +
          fn.name +
          ' exceeds its budget (' +
          fn.lines +
          ' lines, ' +
          fn.branches +
          ' branches)',
      );
      process.exitCode = 1;
    }
  }
}
