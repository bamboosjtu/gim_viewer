import { matrixPolicy, matrixPolicySuffix } from '../../shared/matrixPolicy.js';
/** Owns the patrol collision directory and its lazy DEV mesh transport. */
import * as THREE from 'three';
import type { PatrolDirectory, PatrolPart, PatrolSource } from '@gim/patrol-core/navigation';
import { UnsupportedPatrolSourceError } from '@gim/patrol-core/spatial';
import type { AppState } from '../../app/state.js';
import { DEV_SHAPE_POLICY } from '../../infrastructure/cache/devLodIdentity.js';
import {
  patrolCachePrefix,
  readPatrolCache,
  writePatrolCache,
} from '../../infrastructure/cache/navigation/patrolCache.js';
import { InvalidDevGeometryError } from '../../gim/geometry/sourceGeometryError.js';
import type { ProjectLoadSession } from '../../shared/projectSession.js';
import type { DeviceLod } from '../../viewer/devLodPolicy.js';
import type { DevGlbSerializationDiagnostics } from './glbCacheService.js';
import { createSourcePlacementMatrix } from './devGlbTemplateRuntime.js';
import type { DevGeometryPreprocessor } from './devGeometryWorkerClient.js';
import type { DevLodDiagnostics } from './devLodDiagnostics.js';
import type { DevLodTemplateStore } from './devLodTemplateStore.js';
import type { Occurrence } from './devLodTypes.js';
import { boxTuple, type DevSourceBounds } from './devSpatialCatalog.js';

function hasUnsupportedCollisionSource(d: DevGlbSerializationDiagnostics): boolean {
  // An unsupported declaration only makes the collision template unusable when it affects
  // a visible root. Hidden declarations alone and generic triangulation failures can coexist
  // with otherwise usable geometry.
  return (
    d.unsupportedSourceCount > 0 ||
    !!d.failedVisibleRoots?.some((root) =>
      root.dependencies.some(
        (dependency) => dependency.reason === 'unsupported-or-invalid:Unsupported',
      ),
    )
  );
}

/** A mixed DEV stays partial for browsing even when every visible source was represented.
 * Reuse its L2 triangles only when the source counters fully account for the partial status. */
function partialOnlyFromEmptySources(d: DevGlbSerializationDiagnostics): boolean {
  const rendered = d.renderableModCount + d.renderableStlCount;
  return (
    rendered > 0 &&
    d.emptySourceCount > 0 &&
    rendered + d.emptySourceCount === d.discoveredModCount + d.discoveredStlCount &&
    d.partialSourceCount === 0 &&
    !d.dependencyFailures?.length &&
    d.unsupportedSourceCount === 0 &&
    !d.failedVisibleRootCount &&
    (!d.reason || d.reason === 'empty-device-xml')
  );
}

/** Explicit runtime port; patrol code never reaches into runtime fields directly. */
export interface DevLodPatrolHost {
  readonly diagnostics: DevLodDiagnostics;
  readonly state: AppState;
  readonly session: ProjectLoadSession;
  readonly templateStore: DevLodTemplateStore;
  current(): boolean;
  rows(): Map<string, Occurrence>;
  worker(): DevGeometryPreprocessor | undefined;
  catalogLookupReady(): boolean;
  key(dev: string, lod: DeviceLod): string;
  wanted(): Set<string>;
  template(
    ...args: Parameters<DevLodTemplateStore['template']>
  ): ReturnType<DevLodTemplateStore['template']>;
}

export class DevLodPatrolRuntime {
  private readonly patrolWanted = new Set<string>();
  private readonly patrolGround = new Set<string>();
  private patrolCatalog?: PatrolDirectory;

  constructor(private readonly host: DevLodPatrolHost) {}

  /** Keys whose collision mesh must stay scheduled regardless of browsing policy. */
  wantedKeys(): ReadonlySet<string> {
    return this.patrolWanted;
  }

  isWanted(key: string): boolean {
    return this.patrolWanted.has(key);
  }

  /** Ground-fitting occurrence seeds collected while indexing the catalog. */
  markGround(rootOccurrence: string): void {
    this.patrolGround.add(rootOccurrence);
  }

  async patrolDirectory(signal: AbortSignal): Promise<PatrolDirectory> {
    const { host } = this;
    if (this.patrolCatalog) return this.patrolCatalog;
    if (
      !host.worker() ||
      !host.catalogLookupReady() ||
      host.diagnostics.directoryCompleted < host.rows().size
    )
      throw Error('DEV 来源目录仍在准备');
    const unknown = new Set(
      host.state.sourceGeometry.catalog?.diagnostics.map((d) => d.documentPath),
    );
    const sources: PatrolSource[] = [];
    const ranges = new Map<string, { bounds?: THREE.Box3; unresolved: boolean }>();
    for (const row of host.rows().values()) {
      signal.throwIfAborted();
      const source = await this.patrolSource(row, signal, ranges, unknown);
      if (source) sources.push(source);
    }
    signal.throwIfAborted();
    if (!host.current()) throw Error('DEV 来源已切换');
    return (this.patrolCatalog = { sources, unknown: [...unknown] });
  }

  /** Bounds and load port for one occurrence; undefined means the row is skipped. */
  private async patrolSource(
    row: Occurrence,
    signal: AbortSignal,
    ranges: Map<string, { bounds?: THREE.Box3; unresolved: boolean }>,
    unknown: Set<string | undefined>,
  ): Promise<PatrolSource | undefined> {
    const e = row.entry;
    if (e.boundsQuality === 'empty' && !e.diagnostic) return undefined;
    const approximate = (e.estimatedGeometryCount ?? 0) > 0;
    let bounds = e.sourceBounds ? boxTuple(e.sourceBounds) : undefined;
    if (e.boundsQuality !== 'conservative') {
      const range = await this.patrolRange(e.devPath, bounds, signal, ranges);
      if (range.unresolved) unknown.add(e.devPath);
      bounds = range.bounds;
    }
    if (!bounds) return undefined;
    const matrix = createSourcePlacementMatrix(e.placementMatrix);
    const load = async (signal: AbortSignal) => {
      const t = await this.patrolTemplate(e.devPath, signal);
      return patrolMeshParts(t.template.scene, t.diagnostics.previewShapes);
    };
    return {
      id: e.rootOccurrence,
      assetKey: 'dev:' + e.devPath,
      bounds: bounds.clone().applyMatrix4(matrix),
      matrix,
      support: this.patrolGround.has(e.rootOccurrence),
      estimatedSteelSections: e.estimatedSteelSections,
      approximate,
      estimatedGeometryCount: e.estimatedGeometryCount,
      approximationReasons: e.approximationReasons,
      load,
    };
  }

  /** Cache/worker source envelope shared by every occurrence of one DEV path. */
  private async patrolRange(
    dev: string,
    bounds: THREE.Box3 | undefined,
    signal: AbortSignal,
    ranges: Map<string, { bounds?: THREE.Box3; unresolved: boolean }>,
  ): Promise<{ bounds?: THREE.Box3; unresolved: boolean }> {
    const { host } = this;
    const existing = ranges.get(dev);
    if (existing) return existing;
    const prefix = patrolCachePrefix(
      host.session.sourceSha256 ?? '',
      host.session.projectId ?? null,
      DEV_SHAPE_POLICY + matrixPolicySuffix(matrixPolicy(host.session, host.state.sourceGeometry)),
    );
    const key = prefix + host.key(dev, 2) + '/patrol-source-envelope-v1';
    const cached = await readPatrolCache<DevSourceBounds['sourceBounds']>('coverage', key);
    signal.throwIfAborted();
    if (cached?.length === 6) {
      const hit = { bounds: boxTuple(cached), unresolved: false };
      ranges.set(dev, hit);
      return hit;
    }
    try {
      const local = await host.worker()!.patrolRange(dev);
      signal.throwIfAborted();
      const range = {
        bounds: local.sourceBounds ? boxTuple(local.sourceBounds) : bounds,
        unresolved: local.boundsQuality === 'unknown',
      };
      if (!range.unresolved && local.sourceBounds && host.session.sourceSha256)
        await writePatrolCache('coverage', key, local.sourceBounds, prefix);
      ranges.set(dev, range);
      return range;
    } catch {
      signal.throwIfAborted();
      const range = { bounds, unresolved: true };
      ranges.set(dev, range);
      return range;
    }
  }

  private async patrolTemplate(dev: string, signal: AbortSignal) {
    const { host } = this;
    signal.throwIfAborted();
    const key = host.key(dev, 2);
    this.patrolWanted.add(key);
    host.wanted().add(key);
    try {
      // Entering patrol waits for this exact mesh. Use the foreground priority so
      // pausing automatic LOD refinement cannot strand the collision compiler.
      const result = await host.template(dev, 2, 0);
      signal.throwIfAborted();
      if (!host.current()) throw Error('DEV 来源已切换');
      const terminal = host.templateStore.nullResults.get(key);
      if (!result && terminal) throw new UnsupportedPatrolSourceError(dev + ': ' + terminal);
      if (result?.status === 'partial' && hasUnsupportedCollisionSource(result.diagnostics))
        throw new UnsupportedPatrolSourceError(dev + ': unsupported collision source');
      if (
        !result ||
        (result.status !== 'complete' &&
          !(result.status === 'partial' && partialOnlyFromEmptySources(result.diagnostics))) ||
        result.diagnostics.simplifiedBooleans ||
        result.diagnostics.omittedSmallParts ||
        result.diagnostics.sourceDiagnostics?.length
      )
        throw Error(
          'DEV 原始几何不完整：' +
            dev +
            ' ' +
            (result?.diagnostics.reason ?? result?.status ?? '无三角形'),
        );
      return result;
    } catch (error) {
      if (error instanceof InvalidDevGeometryError && error.sourceEvidence)
        throw new UnsupportedPatrolSourceError(error.message);
      throw error;
    } finally {
      this.patrolWanted.delete(key);
    }
  }
}

export function patrolMeshParts(
  scene: THREE.Object3D,
  previewShapes?: readonly string[],
): PatrolPart[] {
  const parts: PatrolPart[] = [];
  scene.updateMatrixWorld(true);
  scene.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const geo = (obj as THREE.Mesh<THREE.BufferGeometry>).geometry,
      pos = geo.getAttribute('position');
    const positions = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      positions[3 * i] = pos.getX(i);
      positions[3 * i + 1] = pos.getY(i);
      positions[3 * i + 2] = pos.getZ(i);
    }
    const indices = geo.index
      ? Uint32Array.from(geo.index.array)
      : Uint32Array.from({ length: pos.count }, (_, i) => i);
    parts.push({ positions, indices, matrix: obj.matrixWorld.toArray() });
  });
  if (parts.length && previewShapes?.length) parts[0].previewShapes = previewShapes;
  return parts;
}
