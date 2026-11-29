import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../..', import.meta.url));
const git = (...args) =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
const base = process.env.GIM_FORMAT_BASE || 'HEAD';
if (base !== 'HEAD' && !/^[a-f0-9]{40}$/.test(base)) throw Error('Expected a commit SHA');
const changed = git(
  'diff',
  '--name-only',
  '--diff-filter=AM',
  '-z',
  base,
  '--',
  'desktop/src',
  'app/src',
  'packages',
)
  .split('\0')
  .filter((f) => /\.[jt]s$/.test(f) && !f.includes('/__tests__/') && !f.endsWith('.d.ts'));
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
function functions(path, text, previous = false) {
  const ast = ts.createSourceFile(path, text.replace(/\r\n/g, '\n'), ts.ScriptTarget.Latest, true),
    out = [];
  function visit(node) {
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
      if (previous || lines > 80 || branches > 12)
        out.push({
          body: functionTokens(node, ast),
          line: start,
          lines,
          branches,
          name: node.name?.getText() ?? node.parent?.name?.getText() ?? '<callback>',
        });
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  return out;
}
for (const file of changed) {
  const flagged = functions(file, readFileSync(resolve(root, file), 'utf8'));
  if (!flagged.length) continue;
  let previous = '';
  try {
    previous = git('show', base + ':' + file);
  } catch {
    /* new file */
  }
  const old = new Set(functions(file, previous, true).map((f) => f.body));
  for (const f of flagged)
    if (!old.has(f.body))
      console.log(
        (process.env.GITHUB_ACTIONS ? `::warning file=${file},line=${f.line}::` : '') +
          file +
          ':' +
          f.line +
          ' ' +
          f.name +
          ' (' +
          f.lines +
          ' lines, ' +
          f.branches +
          ' branches): review cohesion or split responsibilities',
      );
}
