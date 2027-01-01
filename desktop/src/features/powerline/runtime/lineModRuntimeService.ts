/** Resolve and load the line MOD sources of an inspector object. */
import type { AppState } from '../../../app/state.js';
import type { GimGraphNode } from '@gim/powerline-core/gimGraphTypes.js';

import {
  resolveLineReference,
  type LineEntryLookup,
} from '@gim/powerline-core/linePathNormalize.js';
import {
  createEntryIndex,
  getFileEntryIndex,
  type EntryIndex,
} from '../../../gim/entryResolver.js';
import { parseDev } from '../../../gim/geometry/devParser.js';
import { parsePhm } from '../../../gim/geometry/phmParser.js';
import { StaleSessionError, type SessionScope } from '../../../shared/sessionScope.js';
import { composePlacement, identityPlacement, isUsableAffineMatrix } from '@gim/gim-sdk/geometry';
import { parseLineMod, SourceMatrixDecoder } from '@gim/gim-sdk/parser';
import { PARSER_LIMITS } from '@gim/gim-primitives/parserLimits.js';
import type { LineModPlacement } from '../presentation/lineModSourcePort.js';

import type { LineModRuntimeEntry } from '../presentation/lineModSourcePort.js';

type Link = {
  stringKind?: LineModPlacement['stringKind'];
  path: string;
  slot: string;
  matrix: readonly number[];
  role: string;
  uncertain?: boolean;
};
interface LineModTraversal {
  links: Map<string, Link[]>;
  paths: string[];
  failures: LineModRuntimeEntry[];
}

interface LineModSession {
  scope: SessionScope;
  files: Map<string, File> | null;
  entryIndex?: Promise<EntryIndex>;
  paths: Map<string, Promise<LineModTraversal>>;
  sources: Map<string, Promise<LineModRuntimeEntry>>;
}

const MAX_SOURCES_PER_TYPE = 20_000;
const sessions = new WeakMap<AppState, LineModSession>();

function getSession(state: AppState): LineModSession {
  const scope = state.sessionScope(state.captureProjectSession());
  const files = state.currentFiles;
  const cached = sessions.get(state);
  if (cached?.scope === scope && cached.files === files) return cached;
  const runtime: LineModSession = { scope, files, paths: new Map(), sources: new Map() };
  sessions.set(state, runtime);
  scope.own(() => {
    if (sessions.get(state) === runtime) sessions.delete(state);
  });
  return runtime;
}

function getEntryIndex(runtime: LineModSession): Promise<EntryIndex> {
  if (runtime.entryIndex) return runtime.entryIndex;
  const { scope, files } = runtime;
  const index = scope
    .read(async () => {
      if (files) return getFileEntryIndex(files);
      const { projectId, sourceSha256 } = scope.session;
      if (projectId == null) return createEntryIndex([]);
      const { readExtractionManifest } =
        await import('../../../infrastructure/native/gimExtract.js');
      const manifest = await scope.read(() => readExtractionManifest(projectId, scope.isCurrent));
      if (!manifest || (sourceSha256 && manifest.source_sha256 !== sourceSha256)) {
        throw new Error('线路来源清单不可用，请重新打开工程');
      }
      return createEntryIndex(manifest.entries.map((entry) => entry.path));
    })
    .catch((error: unknown) => {
      runtime.entryIndex = undefined;
      throw error;
    });
  runtime.entryIndex = index;
  return index;
}

async function readText(runtime: LineModSession, path: string): Promise<string | null> {
  const { scope, files } = runtime;
  return scope.read(async () => {
    if (files) {
      const file = files.get(path);
      return file ? new TextDecoder().decode(await file.arrayBuffer()) : null;
    }
    const { projectId } = scope.session;
    if (projectId == null) return null;
    const { readCachedEntry } = await import('../../../infrastructure/native/projectFiles.js');
    const bytes = await scope.read(() => readCachedEntry(projectId, path, scope.isCurrent));
    return new TextDecoder().decode(bytes);
  });
}

function sourceReadFailure(
  runtime: LineModSession,
  path: string,
  error: unknown,
): LineModRuntimeEntry {
  if (error instanceof StaleSessionError) throw error;
  if (!runtime.scope.isCurrent()) throw new StaleSessionError();
  const message = error instanceof Error ? error.message : String(error);
  return { path, source: null, error: `读取线路来源 ${path} 失败：${message}` };
}

function loadSource(runtime: LineModSession, path: string): Promise<LineModRuntimeEntry> {
  const cached = runtime.sources.get(path);
  if (cached) return cached;
  const entry = runtime.scope
    .read(async () => {
      const text = await readText(runtime, path);
      if (text == null) {
        return { path, source: null, error: '源 MOD 文件不在当前工程缓存中' };
      }
      try {
        return { path, source: parseLineMod(text, path) };
      } catch (error) {
        return {
          path,
          source: null,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    })
    .catch((error: unknown) => {
      runtime.sources.delete(path);
      return sourceReadFailure(runtime, path, error);
    });
  runtime.sources.set(path, entry);
  return entry;
}

/** Collect the actual paths already resolved by the line graph builder. */
function collectLineGeometryRefs(node: GimGraphNode) {
  const paths = new Set<string>();
  const owners: Array<{ node: GimGraphNode; path: string }> = [];
  const visited = new Set<string>();
  const walk = (current: GimGraphNode): void => {
    if (visited.has(current.path)) return;
    visited.add(current.path);
    for (const path of [
      ...current.refs.modFiles,
      ...current.refs.devFiles,
      ...current.refs.phmFiles,
    ]) {
      paths.add(path);
      owners.push({ node: current, path });
    }
    for (const child of current.children) walk(child);
  };
  walk(node);
  return { roots: [...paths], owners };
}

async function resolveLineModPaths(
  runtime: LineModSession,
  roots: readonly string[],
): Promise<LineModTraversal> {
  const index = await getEntryIndex(runtime);
  const lookup: LineEntryLookup = {
    exact: (path) => {
      const matches = index.exactCandidates(path);
      return matches.length > 1 ? null : matches[0];
    },
    uniqueBasename: (name) => {
      const matches = index.basenameCandidates(name);
      return matches.length === 1 ? matches[0] : null;
    },
  };
  const pending: string[] = [];
  const visited = new Set<string>();
  const mods: string[] = [];
  const links = new Map<string, Link[]>();
  const failures: LineModRuntimeEntry[] = [];
  const counts = { DEV: 0, PHM: 0, MOD: 0 };

  const enqueue = (path: string | null): void => {
    if (!path || visited.has(path)) return;
    const type = path.slice(path.lastIndexOf('.') + 1).toUpperCase();
    if (type !== 'DEV' && type !== 'PHM' && type !== 'MOD') return;
    if (counts[type] >= MAX_SOURCES_PER_TYPE) {
      throw new RangeError(
        `线路 ${type} 来源超过遍历上限 ${MAX_SOURCES_PER_TYPE}，请选取更具体的对象查看`,
      );
    }
    counts[type]++;
    visited.add(path);
    if (type === 'MOD') mods.push(path);
    else pending.push(path);
  };
  for (const root of roots) {
    const matches = index.exactCandidates(root);
    if (matches.length === 1) enqueue(matches[0]);
  }

  for (let cursor = 0; cursor < pending.length; cursor++) {
    const path = pending[cursor];
    const dependencyKind = /\.dev$/i.test(path) ? 'dev' : 'phm';
    let text: string | null;
    try {
      text = await readText(runtime, path);
    } catch (error) {
      failures.push({ ...sourceReadFailure(runtime, path, error), dependencyKind });
      continue;
    }
    if (text == null) continue;
    let edges: Link[];
    try {
      edges = assemblyLinks(text, path, dependencyKind, lookup);
    } catch (error) {
      failures.push({ ...sourceReadFailure(runtime, path, error), dependencyKind });
      continue;
    }
    links.set(path, edges);
    for (const edge of edges) enqueue(edge.path);
  }
  return { paths: mods, failures, links };
}

/** Reuse a traversal for objects that reference the same set of sources. */
export async function loadLineModSourcesForNode(
  state: AppState,
  node: GimGraphNode,
): Promise<LineModRuntimeEntry[]> {
  const runtime = getSession(state);
  return runtime.scope.read(async () => {
    const { roots, owners } = collectLineGeometryRefs(node);
    if (!roots.length) return [];
    const key = JSON.stringify(roots.slice().sort());
    let pending = runtime.paths.get(key);
    if (!pending) {
      pending = runtime.scope
        .read(() => resolveLineModPaths(runtime, roots))
        .then(
          (result) => {
            if (result.failures.length) runtime.paths.delete(key);
            return result;
          },
          (error: unknown) => {
            runtime.paths.delete(key);
            throw error;
          },
        );
      runtime.paths.set(key, pending);
    }
    const { paths, failures, links } = await pending;
    const placements = projectPlacements(owners, links);
    const entries = [...failures];
    for (const path of paths) {
      const entry = await runtime.scope.read(() => loadSource(runtime, path));
      entries.push(withPlacements(entry, placements.get(path)));
    }
    return entries;
  });
}

function assemblyLinks(
  text: string,
  path: string,
  kind: 'dev' | 'phm',
  lookup: LineEntryLookup,
): Link[] {
  const doc = kind === 'dev' ? parseDev(text, path) : parsePhm(text, path);
  const role = 'type' in doc ? doc.type.toUpperCase() : '';
  const result: Link[] = [];
  const stringKind =
    role === 'STRING' && 'symbolName' in doc
      ? (doc.symbolName
          ?.trim()
          .match(/(?:^|\s)(耐张串|悬垂串|跳线串|分裂线夹)$/)?.[1] as Link['stringKind'])
      : undefined;
  const append = (ref: string, slot: string, matrix: number[]) => {
    const target = resolveLineReference(ref, path, lookup);
    if (target)
      result.push({
        path: target,
        slot,
        matrix,
        role,
        stringKind,
        uncertain: !!doc.sourceDiagnostics?.length,
      });
  };
  for (const edge of doc.solidModels)
    append(edge.solidModelPath, edge.sourceSlot ?? 'solid', edge.transformMatrix);
  if ('subDevices' in doc)
    for (const edge of doc.subDevices)
      append(edge.devPath, 'SUBDEVICE' + edge.sourceIndex, edge.transformMatrix);
  return result;
}

function projectPlacements(
  owners: Array<{ node: GimGraphNode; path: string }>,
  links: Map<string, Link[]>,
) {
  const result = new Map<string, LineModPlacement[]>(),
    trail = new Set<string>();
  let count = 0;
  const walk = (path: string, placement: LineModPlacement) => {
    if (trail.has(path)) return;
    if (
      ++count > PARSER_LIMITS.maxGeometryInstances ||
      trail.size > PARSER_LIMITS.maxRecursionDepth
    )
      throw new RangeError('线路装配超过遍历上限');
    if (/\.mod$/i.test(path)) {
      const group = result.get(path) ?? [];
      group.push(placement);
      result.set(path, group);
      return;
    }
    trail.add(path);
    for (const edge of links.get(path) ?? []) {
      const matrix = composePlacement(placement.matrix, edge.matrix);
      if (!isUsableAffineMatrix(matrix)) continue;
      walk(edge.path, {
        owner: placement.owner,
        route: [...placement.route, edge.slot, edge.path],
        matrix,
        role: edge.role || placement.role,
        stringKind: edge.stringKind ?? placement.stringKind,
        uncertain: placement.uncertain || edge.uncertain,
      });
    }
    trail.delete(path);
  };
  for (const { node, path } of owners) {
    const raw = node.rawProps.TRANSFORMMATRIX;
    const decoder = new SourceMatrixDecoder();
    const matrix = raw ? decoder.read(raw) : identityPlacement;
    decoder.finish();
    walk(path, {
      owner: node.path,
      route: [path],
      matrix: matrix ?? identityPlacement,
      role: node.entityName.toUpperCase(),
      uncertain: !matrix,
    });
  }
  return result;
}

function withPlacements(entry: LineModRuntimeEntry, placements?: LineModPlacement[]) {
  const source = entry.source;
  if (!source || !placements?.length) return entry;
  const t = source.records;
  if (
    'pointNum' in t &&
    t.localPoints.length &&
    !t.points.length &&
    placements.every((p) => ['DRAINAGE_CANALS', 'SLOPE_PROTECTION'].includes(p.role))
  ) {
    return {
      ...entry,
      placements,
      source: {
        ...source,
        records: {
          ...t,
          space: 'local' as const,
          diagnostics: t.diagnostics.filter((d) => d.reason !== 'unconfirmed-coordinate-space'),
        },
      },
    };
  }
  return { ...entry, placements };
}

/** Reuse the inspector's session index, including on semantic-pack warm opens. */
export async function lineSceneSources(
  state: AppState,
  signal: AbortSignal,
): Promise<import('@gim/powerline-viewer/switch').Sources> {
  const runtime = getSession(state),
    index = await getEntryIndex(runtime);
  const { files, scope } = runtime;
  return {
    resolve: index.resolve,
    read: async (path) => {
      if (signal.aborted || !scope.isCurrent()) throw new StaleSessionError();
      return scope.read(async () => {
        const file = files?.get(path);
        if (file?.size) return new Uint8Array(await file.arrayBuffer());
        const { projectId } = scope.session;
        if (projectId == null) throw Error('源文件不可用');
        const { readCachedEntry } = await import('../../../infrastructure/native/projectFiles.js');
        return new Uint8Array(await readCachedEntry(projectId, path, scope.isCurrent));
      });
    },
  };
}

export { sceneInput } from './lineSceneInput.js';
