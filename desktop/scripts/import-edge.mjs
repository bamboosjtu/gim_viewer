import ts from 'typescript';

/** Module Worker entry declared with the native Worker(new URL(..., import.meta.url)) syntax. */
export function workerEntry(node) {
  if (
    !ts.isNewExpression(node) ||
    !ts.isIdentifier(node.expression) ||
    node.expression.text !== 'Worker'
  )
    return;
  const url = node.arguments?.[0];
  if (
    !url ||
    !ts.isNewExpression(url) ||
    !ts.isIdentifier(url.expression) ||
    url.expression.text !== 'URL'
  )
    return;
  const [path, base] = url.arguments ?? [];
  if (
    path &&
    ts.isStringLiteral(path) &&
    base &&
    ts.isPropertyAccessExpression(base) &&
    base.name.text === 'url' &&
    ts.isMetaProperty(base.expression) &&
    base.expression.keywordToken === ts.SyntaxKind.ImportKeyword &&
    base.expression.name.text === 'meta'
  )
    return path;
}

export function dependencySpecifier(node) {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return node.moduleSpecifier;
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
    return node.argument.literal;
  if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)
    return node.arguments[0];
  return workerEntry(node);
}

/** Only a named value import/re-export can be authorized by a symbol-level port. */
export function valueSymbols(node) {
  const clause = node.importClause;
  if (clause?.name) return null;
  const named = clause?.namedBindings ?? node.exportClause;
  if (!named || (!ts.isNamedImports(named) && !ts.isNamedExports(named))) return null;
  return named.elements
    .filter((item) => !item.isTypeOnly)
    .map((item) => (item.propertyName ?? item.name).text);
}

export function erasedImport(node) {
  if (ts.isImportTypeNode(node) || node.isTypeOnly || node.importClause?.isTypeOnly) return true;
  if (ts.isExportDeclaration(node) && node.exportClause && ts.isNamedExports(node.exportClause))
    return (
      node.exportClause.elements.length > 0 && node.exportClause.elements.every((e) => e.isTypeOnly)
    );
  const clause = node.importClause;
  return !!(
    clause &&
    !clause.name &&
    clause.namedBindings &&
    ts.isNamedImports(clause.namedBindings) &&
    clause.namedBindings.elements.length &&
    clause.namedBindings.elements.every((e) => e.isTypeOnly)
  );
}
