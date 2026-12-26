import { matrixPolicy, matrixPolicySuffix } from '../../shared/matrixPolicy.js';
/** Owns the derived DEV catalog: one bounds read/compile and cache write per source. */
import * as THREE from 'three';
import type { AppState, ProjectLoadSession } from '../../app/state.js';
import {
  deleteDevArtifact,
  readDevArtifactBatch,
  readDevArtifactResult,
  type DevArtifactRead,
} from '@desktop/devLodCache.js';
import { DEV_SHAPE_POLICY } from '../../infrastructure/cache/devLodIdentity.js';
import { logger } from '../../utils/logger.js';
import { perfMark, type PerfSession } from '../../utils/perfTimings.js';
import type { BoxViewIndex } from '../../viewer/boxViewIndex.js';
import type { DeviceLod } from '../../viewer/devLodPolicy.js';
import type { DevLodArtifactWriter } from './devLodArtifactWriter.js';
import {
  createDevGeometryPreprocessor,
  type DevGeometryPreprocessor,
} from './devGeometryWorkerClient.js';
import type { DevLodDiagnostics } from './devLodDiagnostics.js';
import type { DevLodSourceWorkset } from './devLodSourceWorkset.js';
import type { MemoryPressure, Occurrence } from './devLodTypes.js';
import {
  DEV_GEOMETRY_VERSION,
  DEV_SPATIAL_CATALOG_VERSION,
  boxTuple,
  type DevSourceBounds,
  type DevSpatialOccurrence,
} from './devSpatialCatalog.js';
import { createSourcePlacementMatrix } from './devGlbTemplateRuntime.js';
import { createLazyGeometrySourceFiles } from './modGeometrySourceFiles.js';
import { ensureGeometryLayers } from './modGeometryScene.js';
import { getSourceGeometryOccurrences } from './sourceGeometryService.js';
import { projectPresentation } from '../presentation/projectPresentationPort.js';

type CatalogSeeds = Awaited<ReturnType<typeof getSourceGeometryOccurrences>>;

/** Explicit runtime port; catalog code never reaches into runtime fields directly. */
export interface DevLodCatalogHost {
  readonly diagnostics: DevLodDiagnostics;
  readonly session: ProjectLoadSession;
  readonly state: AppState;
  readonly sources: DevLodSourceWorkset;
  readonly perf: PerfSession;
  readonly viewIndex: BoxViewIndex;
  current(): boolean;
  scene(): THREE.Scene;
  sourceIdentity(): string;
  setSourceIdentity(identity: string): void;
  rows(): Map<string, Occurrence>;
  selected(): string;
  worker(): DevGeometryPreprocessor | undefined;
  setWorker(worker: DevGeometryPreprocessor): void;
  memoryPressure(): MemoryPressure;
  key(dev: string, lod: DeviceLod): string;
  wanted(): Set<string>;
  anchor(): THREE.Matrix4 | null;
  updateReadiness(row: Occurrence): void;
  markPatrolGround(rootOccurrence: string): void;
  markCatalogLookupReady(): void;
  subscribeCamera(): void;
  finishCatalog(): void;
  requestReady(): void;
  schedule(invalidate?: boolean): void;
  update(): void;
  notifyCoordinateAnchor(): void;
  select(rootOccurrence: string): Promise<unknown>;
  prepareMissingTemplateSources(dev: string): Promise<void>;
  persistArtifact(
    ...args: Parameters<DevLodArtifactWriter['persistArtifact']>
  ): ReturnType<DevLodArtifactWriter['persistArtifact']>;
}

export class DevLodCatalogRuntime {
  private readonly catalogMissPaths = new Set<string>();
  private readonly catalogHints = new Map<string, Promise<DevArtifactRead<DevSourceBounds>>>();

  constructor(private readonly host: DevLodCatalogHost) {}

  catalogMissSources(): readonly string[] {
    return [...this.catalogMissPaths];
  }

  /** Release the prefetch promises; miss diagnostics survive like the runtime's own copy. */
  clearHints(): void {
    this.catalogHints.clear();
  }

  catalogKey(dev: string): string {
    const suffix = matrixPolicySuffix(
      matrixPolicy(this.host.session, this.host.state.sourceGeometry),
    );
    return `${DEV_SPATIAL_CATALOG_VERSION}|${DEV_GEOMETRY_VERSION}|${this.host.sourceIdentity()}|${DEV_SHAPE_POLICY}${suffix}:${dev.toLowerCase()}`;
  }

  /** A catalog read started before the directory loop reaches this DEV also
   * short-circuits already-queued LOD0 work for a validated empty source. */
  catalogHint(dev: string): Promise<DevArtifactRead<DevSourceBounds>> {
    const existing = this.catalogHints.get(dev);
    if (existing) return existing;
    const pending = readDevArtifactResult<DevSourceBounds>(
      'catalog',
      this.catalogKey(dev),
      this.host.session,
    );
    this.catalogHints.set(dev, pending);
    return pending;
  }

  markEmptyDev(dev: string): void {
    for (const row of this.host.rows().values()) {
      if (row.entry.devPath.toLowerCase() !== dev.toLowerCase()) continue;
      row.entry.templateStatus = 'empty';
      row.desired = 0;
      this.host.wanted().delete(this.host.key(dev, 0));
      this.host.wanted().delete(this.host.key(dev, 1));
      this.host.wanted().delete(this.host.key(dev, 2));
      this.host.updateReadiness(row);
    }
    this.host.worker()?.cancelQueued(this.host.wanted());
  }

  async start(): Promise<void> {
    const { host } = this;
    ensureGeometryLayers(host.state, host.scene());
    if (!host.sourceIdentity() && host.state.currentFiles) {
      // Without a verified source SHA, templates are session-local and persistence is disabled.
      host.setSourceIdentity(`session:${host.session.generation}`);
    }
    let files = host.state.currentFiles;
    if (!files) {
      files = createLazyGeometrySourceFiles(
        host.session.projectId,
        host.state.substationEntryPaths,
        host.state.substationEntrySizes,
        () => host.current(),
      );
    }
    // Healthy warm catalogs do not preload sources. Missing derived catalogs
    // use the same bounded immutable File workset as freshly extracted sources.
    const seeds = await getSourceGeometryOccurrences(host.state, host.session);
    if (!host.current()) return;
    host.diagnostics.sourcePlacementWarnings =
      host.state.sourceGeometry.catalog?.diagnostics.length ?? 0;
    host.sources.sourceFiles = files;
    const worker = createDevGeometryPreprocessor(host.state, host.session, files, (path) =>
      host.sources.readForWorker(path),
    );
    host.setWorker(worker);
    worker.setMemoryPressure?.(host.memoryPressure());
    host.diagnostics.workerCount = worker.workerCount;
    worker.onActivity = () => host.requestReady();
    host.subscribeCamera();
    const catalogEntries = this.indexOccurrences(seeds);
    const catalogWriteAdmissions = new Map<string, Promise<void>>();
    this.prefetchCatalog(catalogEntries);
    const CATALOG_CONCURRENCY = Math.max(32, worker.workerCount * 8);
    // Stream catalog bounds: a single slow DEV must not block the next batch.
    // This was the substation02 1395/3326 stall: Promise.all(batch of 8) waited
    // for one pathological bounds task while the other workers had no new rows.
    let nextCatalog = 0;
    const consumeCatalog = async (): Promise<void> => {
      while (host.current()) {
        const index = nextCatalog++;
        if (index >= catalogEntries.length) return;
        const [dev, instances] = catalogEntries[index];
        let bounds: DevSourceBounds;
        try {
          bounds = await this.resolveCatalog(dev, catalogWriteAdmissions);
        } catch (error) {
          if (!host.current() && (error as Error)?.name === 'AbortError') return;
          throw error;
        }
        if (!host.current()) return;
        this.applyCatalog(dev, instances, bounds);
        host.schedule();
        // Rows are available before backpressure. A fixed number of catalog
        // producers retain their small metadata until writer admission.
        await catalogWriteAdmissions.get(dev);
        catalogWriteAdmissions.delete(dev);
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(CATALOG_CONCURRENCY, catalogEntries.length) }, () =>
        consumeCatalog(),
      ),
    );
    if (!host.current()) return;
    host.markCatalogLookupReady();
    host.diagnostics.catalogReady = true;
    host.finishCatalog();
    await projectPresentation().refreshDeviceBounds(host.state, () => host.current());
    if (!host.current()) return;
    perfMark('DEV directory ready', { ...host.diagnostics, fingerprints: undefined }, host.perf);
    host.update();
  }

  private indexOccurrences(seeds: CatalogSeeds) {
    const { host } = this;
    const byDev = new Map<string, CatalogSeeds>();
    for (const seed of seeds) {
      if (/道路|地坪|场坪|楼板|踏步|台阶|楼梯|平台|坡道|路面/.test(seed.name))
        host.markPatrolGround(seed.id);
      const dev = normalize(seed.devPath),
        list = byDev.get(dev) ?? [];
      list.push(seed);
      byDev.set(dev, list);
      const row: Occurrence = {
        entry: {
          devPath: dev,
          sourceBounds: null,
          boundsQuality: 'unknown',
          primitiveCounts: {},
          unsupportedTypes: [],
          instanceKey: `dev:${dev}#${seed.id}`,
          rootOccurrence: seed.id,
          placementMatrix: seed.placementMatrix,
          templateStatus: 'unrequested',
        },
        inView: true,
        box: null,
        desired: 0,
        browseDesired: 0,
        displayed: 0,
        catalogResolved: false,
      };
      host.rows().set(seed.id, row);
      host.updateReadiness(row);
    }
    host.diagnostics.occurrences = seeds.length;
    host.diagnostics.uniqueDevSources = byDev.size;
    host.notifyCoordinateAnchor();
    const catalogEntries = [...byDev];
    // Main transformers / GIS / arresters are the visual anchors of a station;
    // their catalog bounds must not be left behind hundreds of small rows.
    const importantDev = (instances: CatalogSeeds): number =>
      instances.some((seed) => /主变|变压器|HGIS|GIS|避雷器|出线|母线/.test(seed.name ?? ''))
        ? 0
        : 1;
    catalogEntries.sort(
      (a, b) => importantDev(a[1]) - importantDev(b[1]) || b[1].length - a[1].length,
    );
    return catalogEntries;
  }

  private async resolveCatalog(
    dev: string,
    catalogWriteAdmissions: Map<string, Promise<void>>,
  ): Promise<DevSourceBounds> {
    const { host } = this;
    const catalogRead = await this.catalogHint(dev);
    if (!host.current())
      throw new DOMException('DEV directory left the current view', 'AbortError');
    let bounds = catalogRead.status === 'hit' ? (catalogRead.value ?? null) : null;
    const validBounds =
      bounds &&
      bounds.devPath === dev &&
      ['conservative', 'unknown', 'empty'].includes(bounds.boundsQuality) &&
      (!bounds.sourceBounds ||
        (bounds.sourceBounds.length === 6 &&
          bounds.sourceBounds.every(Number.isFinite) &&
          bounds.sourceBounds.slice(0, 3).every((v, i) => v <= bounds!.sourceBounds![i + 3])));
    if (validBounds) {
      this.catalogMissPaths.delete(dev);
      host.diagnostics.catalogHits++;
      host.diagnostics.cacheHits++;
    } else {
      this.catalogMissPaths.add(dev);
      if (catalogRead.status === 'invalid') {
        host.diagnostics.cacheInvalidCount++;
        host.diagnostics.errors.push(`目录缓存无效 ${dev}: ${catalogRead.error ?? ''}`);
        await deleteDevArtifact('catalog', this.catalogKey(dev), host.session);
      } else if (catalogRead.status === 'read-error') {
        host.diagnostics.cacheReadErrorCount++;
        host.diagnostics.errors.push(`目录缓存读取失败 ${dev}: ${catalogRead.error ?? ''}`);
      }
      if (host.diagnostics.errors.length > 32) host.diagnostics.errors.shift();
      try {
        // Bounds traverse the same DEV/PHM/MOD sources as compilation.
        // Feed both consumers one batched reachable workset on real misses.
        await host.prepareMissingTemplateSources(dev);
        if (!host.current())
          throw new DOMException('DEV directory left the current view', 'AbortError');
        bounds = await host.worker()!.bounds(dev);
      } catch (error) {
        if (!host.current())
          throw new DOMException('DEV directory left the current view', 'AbortError');
        bounds = {
          devPath: dev,
          sourceBounds: null,
          boundsQuality: 'unknown',
          primitiveCounts: {},
          unsupportedTypes: [],
          diagnostic: String(error),
        };
        host.diagnostics.errors.push(`目录 ${dev}: ${String(error)}`);
        if (host.diagnostics.errors.length > 32) host.diagnostics.errors.shift();
      }
      if (!host.current())
        throw new DOMException('DEV directory left the current view', 'AbortError');
      if (bounds && !bounds.diagnostic && host.session.sourceSha256) {
        catalogWriteAdmissions.set(
          dev,
          host.persistArtifact('catalog', this.catalogKey(dev), bounds, undefined, dev),
        );
      }
    }
    return (
      bounds ?? {
        devPath: dev,
        sourceBounds: null,
        boundsQuality: 'unknown',
        primitiveCounts: {},
        unsupportedTypes: [],
        diagnostic: 'missing-catalog-bounds',
      }
    );
  }

  private applyCatalog(dev: string, instances: CatalogSeeds, bounds: DevSourceBounds): void {
    const { host } = this;
    host.markCatalogLookupReady();
    host.diagnostics.absoluteConeCount += bounds.absoluteConeCount ?? 0;
    const emptySource = !bounds.diagnostic && bounds.boundsQuality === 'empty';
    for (const seed of instances) {
      const matrix = seed.placementMatrix;
      const entry: DevSpatialOccurrence = {
        ...bounds,
        instanceKey: `dev:${dev}#${seed.id}`,
        rootOccurrence: seed.id,
        placementMatrix: matrix,
        templateStatus: 'unrequested',
      };
      const box =
        bounds.boundsQuality === 'conservative' && bounds.sourceBounds
          ? boxTuple(bounds.sourceBounds).applyMatrix4(
              (host.anchor()?.clone() ?? new THREE.Matrix4()).multiply(
                createSourcePlacementMatrix(matrix),
              ),
            )
          : null;
      const row = host.rows().get(seed.id)!;
      row.entry = { ...entry, templateStatus: emptySource ? 'empty' : row.entry.templateStatus };
      row.box = box;
      row.catalogResolved = true;
      host.viewIndex.set(seed.id, box);
      host.updateReadiness(row);
      if (emptySource) host.diagnostics.emptyOccurrences++;
      if (bounds.boundsQuality === 'unknown') {
        host.diagnostics.unknownBounds++;
        host.state.deviceUnknownBounds.add(seed.id);
      }
    }
    if (emptySource) {
      host.wanted().delete(host.key(dev, 0));
      host.worker()?.cancelQueued(host.wanted());
    }
    host.diagnostics.directoryCompleted += instances.length;
    host.requestReady();
    if (instances.some((seed) => seed.id === host.selected()))
      void host.select(host.selected()).catch((error) => logger.warn('[DEV selected]', error));
  }

  private prefetchCatalog(catalogEntries: [string, CatalogSeeds][]): void {
    const { host } = this;
    let catalogReadTail = Promise.resolve();
    for (let start = 0; start < catalogEntries.length; start += 64) {
      const devs = catalogEntries
        .slice(start, start + 64)
        .map(([dev]) => dev)
        .filter((dev) => !this.catalogHints.has(dev));
      if (!devs.length) continue;
      const first = start === 0;
      const batch = catalogReadTail.then(async () => {
        if (!host.current()) return new Map<string, DevArtifactRead<DevSourceBounds>>();
        try {
          const reads = await readDevArtifactBatch<DevSourceBounds>(
            'catalog',
            devs.map((dev) => this.catalogKey(dev)),
            host.session,
            4 * 1024 * 1024,
          );
          if (!(reads instanceof Map)) throw Error('catalog prefetch returned no map');
          if (first && devs.every((dev) => reads.get(this.catalogKey(dev))?.status === 'miss')) {
            host.markCatalogLookupReady();
            host.update();
          }
          return reads;
        } finally {
          if (first) host.markCatalogLookupReady();
        }
      });
      catalogReadTail = batch.then(
        () => {},
        () => {},
      );
      for (const dev of devs) {
        const fallback = () =>
          host.current()
            ? readDevArtifactResult<DevSourceBounds>(
                'catalog',
                this.catalogKey(dev),
                host.session,
              ).catch((error) => ({ status: 'read-error' as const, error: String(error) }))
            : Promise.resolve({ status: 'read-error' as const, error: 'session expired' });
        this.catalogHints.set(
          dev,
          batch.then((reads) => {
            const read = reads.get(this.catalogKey(dev));
            if (read && read.status !== 'deferred') return read;
            return fallback();
          }, fallback),
        );
      }
    }
  }
}

function normalize(path: string) {
  return path.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
}
