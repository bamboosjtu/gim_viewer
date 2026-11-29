import { dependencySpecifier, erasedImport } from './import-edge.mjs';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { posix } from 'node:path';

// Only named forwards from the matching format-neutral SDK module may cross
// the domain facade. The projection entry also contains GIM-specific adapters.
const projectionEntry = new URL(
  '../../packages/gim-sdk/src/projection/projection.ts',
  import.meta.url,
);
const projectionAst = ts.createSourceFile(
  'projection.ts',
  readFileSync(projectionEntry, 'utf8'),
  ts.ScriptTarget.Latest,
  true,
);
const domainProjections = new Map();
for (const statement of projectionAst.statements) {
  if (
    !ts.isExportDeclaration(statement) ||
    !statement.exportClause ||
    !ts.isNamedExports(statement.exportClause)
  )
    continue;
  const match = /^(?:\.\/|\.\.\/semantic\/catalog\/)(\w+)\.js$/.exec(
    statement.moduleSpecifier?.text,
  );
  if (match)
    domainProjections.set(
      `engineering/${match[1]}.ts`,
      new Set(statement.exportClause.elements.map((item) => item.name.text)),
    );
}

/** Capability rules supplement directory ownership during incremental extraction. */
export function coreBoundaryErrors(source, path) {
  const errors = [];
  const sourceCapability =
    /^source\/(?:source|sourceGraph|sourceEvidence|sourceDocuments|sourceComposition|buildSources|ifcSourceRecords|engineeringModel)\.ts$/.test(
      path,
    );
  const projection = /^projection\/(?:projection|navigation|inventory|sourceProjection)\.ts$/.test(
    path,
  );
  const geometry = path.startsWith('geometry/') && path !== 'geometry/representationAddresses.ts';
  const fusion = path === 'engineering/fusion.ts' || path === 'engineering/representations.ts';
  const ast = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  function visit(node) {
    const specifier = dependencySpecifier(node);
    if (specifier && ts.isStringLiteral(specifier)) {
      const name = specifier.text;
      const sdk = name === '@gim/gim-sdk' || name.startsWith('@gim/gim-sdk/');
      const suffix = sdk ? name.slice('@gim/gim-sdk/'.length) : '';
      const capabilities = {
        source: 'source/source.js',
        semantic: 'semantic/semantic.js',
        geometry: 'geometry/geometry.js',
        engineering: 'engineering/fusion.js',
        projection: 'projection/projection.js',
        'source-adapter': 'adapters/semanticAdapter.js',
      };
      const target = sdk
        ? (capabilities[suffix] ?? suffix)
        : name.startsWith('.')
          ? posix.normalize(posix.join(posix.dirname(path), name))
          : name;
      if (
        path === 'geometry/representationAddresses.ts' &&
        /^(?:app|gim|source|semantic|projection|adapters|engineering|services|viewer|ui|@desktop|@tauri-apps|@gim\/measurement-core|three|web-ifc)/.test(
          target,
        )
      )
        errors.push(`${path}: address index cannot depend on semantic or host state (${name})`);
      const classifier =
        /(?:^|\/)(?:classify|normalize|semantic|semanticAdapter|recognizeSource|catalogClassification|objectEvidence)\.js$/.test(
          target,
        );
      const bindings = node.importClause?.namedBindings;
      const typeOnly = erasedImport(node);
      if (sdk && !typeOnly) {
        if (/^(?:ui|viewer)\//.test(path))
          errors.push(`${path}: SDK runtime belongs behind service ports (${name})`);
        // SDK capability layers cannot import sibling capabilities at runtime.
        // 'engineering' is excluded: that local path also matches the desktop
        // domain facades, which the domain-forward rule governs instead.
        const siblingBans = {
          source: ['semantic', 'geometry', 'engineering', 'projection', 'source-adapter'],
          semantic: ['source', 'geometry', 'engineering', 'projection', 'source-adapter'],
          geometry: ['semantic', 'engineering', 'projection', 'source-adapter'],
          projection: ['source', 'semantic', 'geometry', 'engineering', 'source-adapter'],
          adapters: ['geometry', 'engineering', 'projection'],
        };
        const ownLayer = /^(source|semantic|geometry|engineering|projection|adapters)\//.exec(
          path,
        )?.[1];
        if (siblingBans[ownLayer]?.includes(suffix))
          errors.push(`${path}: capability layer cannot import a sibling capability (${name})`);
        const domainSymbols = domainProjections.get(path);
        const domainForward =
          name === '@gim/gim-sdk/projection' &&
          domainSymbols &&
          ts.isExportDeclaration(node) &&
          node.exportClause &&
          ts.isNamedExports(node.exportClause) &&
          node.exportClause.elements.every((item) =>
            domainSymbols.has((item.propertyName ?? item.name).text),
          );
        if (
          path.startsWith('engineering/') &&
          !domainForward &&
          !/^(?:engineering|semantic|shared)\//.test(target)
        )
          errors.push(`${path}: domain facade cannot import format capabilities (${name})`);
        if (name === '@gim/gim-sdk' && (projection || geometry || fusion))
          errors.push(`${path}: consume a specific core capability (${name})`);
      }
      if (
        sourceCapability &&
        !typeOnly &&
        (classifier ||
          target.startsWith('semantic/') ||
          target === 'geometry/geometry.js' ||
          name === '@gim/gim-sdk')
      )
        errors.push(`${path}: source cannot execute recognition, geometry or binding (${name})`);
      if (projection && !typeOnly && target === 'source/source.js')
        errors.push(`${path}: projection cannot invoke source extraction (${name})`);
      if (projection && !typeOnly && target.endsWith('/sourceGraph.js')) {
        const names =
          bindings && ts.isNamedImports(bindings)
            ? bindings.elements
                .filter((item) => !item.isTypeOnly)
                .map((item) => (item.propertyName ?? item.name).text)
            : null;
        if (!names || names.some((value) => value !== 'engineeringSourceRecords'))
          errors.push(`${path}: projection may only consume source-record selectors (${name})`);
      }
      if (projection && classifier && !typeOnly)
        errors.push(`${path}: projection cannot classify source objects (${name})`);
      if (geometry && !typeOnly && /^(?:semantic|engineering|projection|adapters)\//.test(target))
        errors.push(`${path}: geometry cannot consume semantic ownership (${name})`);
      if (fusion && classifier && !typeOnly)
        errors.push(`${path}: fusion cannot reclassify semantic objects (${name})`);
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  return errors;
}
