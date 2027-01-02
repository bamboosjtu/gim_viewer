import type { AppState } from '../app/state.js';
import type { BufferGeometry, Material, Texture } from 'three';
import { recordHostMemory } from './runtime.js';
import { engineeringSemanticEvidence } from './engineeringEvidence.js';
import { perfIfcPublicationSnapshot, perfProductMomentSnapshot } from '../utils/perfTimings.js';
const n = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

/** Read existing owners/counters only. No parser, source scan, refinement or validation rules. */
function publicationReady(state: AppState, semantic: boolean) {
  return (
    !state.viewState.stationSceneSaving &&
    (state.currentProjectType !== 'substation' || semantic) &&
    !state.sourceGeometry.cachePending
  );
}
export function benchmarkProgress(state: AppState) {
  const station = state.viewState.station;
  const dev = state.deviceLodRuntime?.diagnostics;
  const ifcPublication = perfIfcPublicationSnapshot();
  const line = state.currentProjectType === 'transmission_line';
  const linePersistence = state.lineCachePersistence;
  const moments = perfProductMomentSnapshot(),
    spatialMoment = moments.spatialSemanticReady;
  const backgroundStatus =
    state.currentProjectType !== 'substation' || state.currentIfcEntries.length === 0
      ? 'not-applicable'
      : spatialMoment === null
        ? 'pending'
        : spatialMoment.meta?.available === false
          ? 'failed'
          : 'ready';
  const cachePersistenceStatus =
    state.currentProjectType !== 'substation'
      ? 'not-applicable'
      : moments.cachePersistenceReady?.meta?.available === false
        ? 'failed'
        : moments.cachePersistenceReady
          ? 'ready'
          : 'not-observed';
  const semantic = line
    ? !!state.currentGimGraph
    : state.currentProjectType === 'equipment'
      ? !!state.currentCbmTree
      : state.engineering.status === 'ready' || state.engineering.status === 'partial';
  const semanticFailure =
    state.currentProjectType === 'substation' &&
    (state.engineering.status === 'error' ||
      ['engineering-build-failed', 'engineering-progress-stalled'].includes(
        state.engineering.failureCode ?? '',
      ));
  const backgroundSettled =
    backgroundStatus !== 'pending' && (state.currentProjectType !== 'substation' || semantic);
  const engineeringTreeSettled =
    state.currentProjectType !== 'substation' ||
    ['ready', 'error'].includes(state.engineering.treeStatus);
  const baseSettled = dev
    ? dev.baseRepresentationsSettled === true
    : !state.ifcLoading.pending &&
      (station?.scene.ifcFiles ?? state.ifc.loadedModels.size) === state.currentIfcEntries.length;
  const engineeringBuildPending =
    state.currentProjectType === 'substation' && state.engineering.buildPending;
  return {
    semantic,
    semanticFailure,
    semanticStatus: state.engineering.status,
    engineeringBuildPending,
    automaticTimingPolicy: 'semantic-base-without-cache-v1',
    geometryTimingPolicy: 'in-viewport-model-draw-submitted-v1',
    engineeringTreeSettled,
    engineeringProgress: state.engineering.progress ? { ...state.engineering.progress } : null,
    engineeringFailureCode: state.engineering.failureCode,
    automaticSettled:
      semantic &&
      !engineeringBuildPending &&
      !state.ifcLoading.pending &&
      (line || baseSettled) &&
      n(dev?.pending) === 0 &&
      n(dev?.viewPendingOccurrences) === 0,
    backgroundSettled: backgroundSettled && !engineeringBuildPending && engineeringTreeSettled,
    backgroundStatus,
    cachePersistenceStatus,
    cacheSettled:
      publicationReady(state, semantic) &&
      !engineeringBuildPending &&
      (!dev || dev.cacheWritesSettled === true) &&
      !['loading', 'saving'].includes(state.engineering.cacheStatus) &&
      (station !== undefined || ifcPublication.settled >= state.currentIfcEntries.length) &&
      (!line ||
        linePersistence === 'saved' ||
        linePersistence === 'failed' ||
        linePersistence === 'not-applicable'),
    workload: sceneWorkload(state),
    cache: {
      engineering: state.engineering.cacheStatus,
      linePersistence,
      devCatalogHits: n(dev?.catalogHits),
      devLodHits: Array.isArray(dev?.lodHits) ? [...(dev.lodHits as number[])] : [],
      devLodMisses: Array.isArray(dev?.lodMisses) ? [...(dev.lodMisses as number[])] : [],
      writePending: n(dev?.cacheWritePendingCount) + (state.sourceGeometry.cachePending ? 1 : 0),
      writeFailures:
        n(dev?.artifactWriteFailures) +
        n(dev?.catalogWriteFailures) +
        ifcPublication.failed +
        (linePersistence === 'failed' ? 1 : 0) +
        (state.sourceGeometry.cacheError ? 1 : 0),
      readFailures: n(dev?.cacheReadErrorCount),
    },
  };
}
const encoder = new TextEncoder();
const decoder = new TextDecoder();
async function hashBytes(bytes: Uint8Array<ArrayBuffer>) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
    .map((value) => value.toString(16).padStart(2, '0'))
    .join('');
}
/** Preserve JSON.stringify bytes without constructing one large UTF-16 string. */
function hash(value: readonly unknown[] | Record<string, readonly unknown[]>) {
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  const append = (text: string) => {
    const chunk = encoder.encode(text);
    chunks.push(chunk);
    size += chunk.length;
  };
  const appendRows = (rows: readonly unknown[]) => {
    append('[');
    for (let index = 0; index < rows.length; index += 256) {
      if (index) append(',');
      append(JSON.stringify(rows.slice(index, index + 256)).slice(1, -1));
    }
    append(']');
  };
  if (Array.isArray(value)) appendRows(value);
  else {
    append('{');
    const entries = Object.entries(value as Record<string, readonly unknown[]>);
    for (const [index, [section, rows]] of entries.entries()) {
      if (index) append(',');
      append(JSON.stringify(section) + ':');
      appendRows(rows);
    }
    append('}');
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return hashBytes(bytes);
}

interface GeometryFingerprintRow {
  orderPrefix: string;
  bytes: Uint8Array<ArrayBuffer>;
  fullOrder?: string;
}

/** Preserve the serialized [id,lod,parts] array and its original sort order. */
function hashGeometryRows(rows: GeometryFingerprintRow[]) {
  rows.sort((a, b) => {
    let left = a.orderPrefix,
      right = b.orderPrefix;
    if (left.startsWith(right) || right.startsWith(left)) {
      // Only overlapping sort prefixes need the full array-to-string key.
      left = a.fullOrder ??= String(JSON.parse(decoder.decode(a.bytes)));
      right = b.fullOrder ??= String(JSON.parse(decoder.decode(b.bytes)));
    }
    return left < right ? -1 : left > right ? 1 : 0;
  });
  const bytes = new Uint8Array(
    2 + Math.max(0, rows.length - 1) + rows.reduce((sum, row) => sum + row.bytes.length, 0),
  );
  let offset = 0;
  bytes[offset++] = 91; // [
  for (const { bytes: row } of rows) {
    if (offset > 1) bytes[offset++] = 44; // ,
    bytes.set(row, offset);
    offset += row.length;
  }
  bytes[offset] = 93; // ]
  rows.length = 0;
  return hashBytes(bytes);
}
// Only explicit diagnostics keep references to the canonical bytes already
// produced for the structural fingerprint. Drain them after settlement.
export class DevResidencyPages {
  private rows: Array<{ bytes: Uint8Array; template: string; decision: string; cost: number }> = [];
  private used = 0;
  private omitted = 0;

  add(bytes: Uint8Array, template?: string, decision = 'unknown') {
    const cost = bytes.length + (template?.length ?? 0) * 3;
    if (
      !template ||
      cost > 512 * 1024 ||
      this.used + cost > 48 * 1024 * 1024 ||
      this.rows.length >= 65536
    ) {
      this.omitted++;
      return;
    }
    this.rows.push({ bytes, template, decision, cost });
    this.used += cost;
  }

  take() {
    const rows: [string, string, string][] = [];
    let size = 0;
    while (this.rows.length && rows.length < 512) {
      const row = this.rows[this.rows.length - 1];
      if (size + row.cost > 512 * 1024) break;
      size += row.cost;
      rows.push([row.template, decoder.decode(row.bytes), row.decision]);
      this.rows.pop();
    }
    return { rows, remaining: this.rows.length, omitted: this.omitted };
  }
}

async function geometryEvidence(state: AppState, capture?: DevResidencyPages) {
  const rows: GeometryFingerprintRow[] = [];
  const geometries = new Set<BufferGeometry>(),
    materials = new Set<Material>(),
    textures = new Set<Texture>(),
    buffers = new Set<ArrayBufferLike>();
  let roots = 0,
    meshes = 0,
    finite = true,
    missingBounds = 0;
  const round = (values: readonly number[]) =>
    values.map((v) => {
      if (!Number.isFinite(v)) finite = false;
      return Math.round(v * 1e6) / 1e6;
    });
  state.deviceLodRuntime?.forEachLoadedRoot?.((id, root, lod, template, decision) => {
    roots++;
    const parts: unknown[] = [];
    root.traverse((object) => {
      const mesh = object as unknown as {
        geometry?: BufferGeometry;
        material?: Material | Material[];
      };
      if (!mesh.geometry) return;
      const g = mesh.geometry;
      meshes++;
      if (!geometries.has(g)) {
        geometries.add(g);
        for (const a of Object.values(g.attributes)) {
          const value = a.array;
          if (value) buffers.add(value.buffer);
        }
        if (g.index) buffers.add(g.index.array.buffer);
      }
      for (const m of Array.isArray(mesh.material)
        ? mesh.material
        : mesh.material
          ? [mesh.material]
          : []) {
        if (materials.has(m)) continue;
        materials.add(m);
        for (const value of Object.values(m))
          if (value && typeof value === 'object' && (value as Texture).isTexture)
            textures.add(value as Texture);
      }
      if (!g.boundingBox) missingBounds++;
      parts.push([
        g.getAttribute('position')?.count ?? 0,
        g.index?.count ?? 0,
        g.boundingBox
          ? round([...g.boundingBox.min.toArray(), ...g.boundingBox.max.toArray()])
          : null,
        round(object.matrixWorld.elements),
      ]);
    });
    const bytes = encoder.encode(JSON.stringify([id, lod, parts]));
    rows.push({ orderPrefix: `${id},${lod},`, bytes });
    capture?.add(bytes, template, decision);
  });
  let bytes = 0;
  for (const buffer of buffers) bytes += buffer.byteLength;
  const available = !!state.deviceLodRuntime?.forEachLoadedRoot;
  recordHostMemory({
    name: 'dev-geometry-cpu-buffer-capacity',
    scope: 'graphics',
    method: 'unique-three-backing-buffers',
    quality: 'measured-capacity',
    availability: available ? 'available' : 'not-applicable',
    bytes: available ? bytes : null,
    sampleDelayMs: 0,
  });
  return {
    scope: 'DEV-representations-only',
    available,
    roots,
    meshes,
    geometries: geometries.size,
    materials: materials.size,
    textures: textures.size,
    cpuBufferBytes: bytes,
    gpuBytes: null,
    gpuAvailability: 'unsupported',
    finite,
    missingBounds,
    structuralFingerprint: available ? await hashGeometryRows(rows) : null,
    fingerprintKind: 'structural-counts-bounds-transforms',
    quantizationMetres: 1e-6,
  };
}
export async function benchmarkEvidence(state: AppState, capture?: DevResidencyPages) {
  const session = state.captureProjectSession(),
    snapshot = state.engineering.snapshot,
    progress = benchmarkProgress(state);
  const sources = state.engineering.sources;
  const referenceStatuses: Record<string, number> = {};
  for (const reference of sources?.graph.references ?? [])
    referenceStatuses[reference.status] = (referenceStatuses[reference.status] ?? 0) + 1;
  const canonicalIfc = (path: string) => path.replace(/\\/g, '/').toLowerCase();
  const archiveIfc = new Set((sources?.graph.ifcPaths ?? []).map(canonicalIfc));
  const spatialIfc = new Set((sources?.models ?? []).map((model) => canonicalIfc(model.path)));
  const ifcManifest = sources
    ? {
        archiveSources: archiveIfc.size,
        spatialModels: sources.models.length,
        missing: [...archiveIfc].filter((path) => !spatialIfc.has(path)).length,
        extra: [...spatialIfc].filter((path) => !archiveIfc.has(path)).length,
        duplicate: sources.models.length - spatialIfc.size,
        parseErrors: sources.models.filter((model) => !!model.error).length,
      }
    : null;
  const engineeringCoverage =
    state.currentProjectType === 'substation'
      ? {
          complete: sources?.complete ?? null,
          incompleteReasons: [...(sources?.incompleteReasons ?? [])].sort(),
          referenceStatuses,
          graphDiagnostics: sources?.graph.diagnostics.length ?? null,
          ifcManifest,
          sourceCount: progress.workload.sources,
          entityCount: progress.workload.entities,
          pendingEntityCount: snapshot?.pending.length ?? null,
        }
      : null;
  const geometryDiagnostics = {
    templates: state.geometryDiagnosticsByDevPath.size,
    statuses: {} as Record<string, number>,
    nonFailureReasons: {} as Record<string, number>,
  };
  const failedGeometryReasons: Record<string, number> = {};
  const partialGeometryReasons: Record<string, number> = {};
  const failedSourcePaths: string[] = [];
  let failedVisibleRoots = 0,
    sourceEvidenceComplete = true;
  for (const diagnostic of state.geometryDiagnosticsByDevPath.values()) {
    geometryDiagnostics.statuses[diagnostic.status] =
      (geometryDiagnostics.statuses[diagnostic.status] ?? 0) + 1;
    if (diagnostic.status === 'failed') {
      const reason = diagnostic.reason ?? 'unknown';
      failedGeometryReasons[reason] = (failedGeometryReasons[reason] ?? 0) + 1;
      failedSourcePaths.push(diagnostic.devPath.replace(/\\/g, '/').toLowerCase());
      failedVisibleRoots += diagnostic.failedVisibleRootCount ?? 0;
      if (!(
        (reason === 'source-invalid' && diagnostic.detail?.startsWith('source-origin-span-v1')) ||
        (reason === 'missing-dependency' &&
          diagnostic.detail?.startsWith('source-reference-missing-v1'))
      ))
        sourceEvidenceComplete = false;
    } else if (diagnostic.reason)
      geometryDiagnostics.nonFailureReasons[diagnostic.reason] =
        (geometryDiagnostics.nonFailureReasons[diagnostic.reason] ?? 0) + 1;
    if (diagnostic.status === 'partial') {
      const causes = [
        Object.values(diagnostic.unsupportedPrimitiveTypeCounts).some(Boolean)
          ? 'unsupported-primitive'
          : null,
        (diagnostic.omittedSmallParts ?? 0) > 0 || (diagnostic.simplifiedBooleans ?? 0) > 0
          ? 'lod-policy-simplification'
          : null,
        (diagnostic.emptySourceCount ?? 0) > 0 ? 'empty-source' : null,
      ].filter((reason): reason is string => !!reason);
      for (const cause of causes.length ? causes : ['unclassified'])
        partialGeometryReasons[cause] = (partialGeometryReasons[cause] ?? 0) + 1;
    }
  }
  const geometryDefects = {
    failedSourceCount: failedSourcePaths.length,
    failedSourceSetDigest: failedSourcePaths.length ? await hash(failedSourcePaths.sort()) : null,
    failedOccurrences: progress.workload.failed,
    failedVisibleRoots,
    failedReasons: failedGeometryReasons,
    sourceEvidenceComplete,
  };
  const catalogCacheEvidence = await cacheMissEvidence(state, failedSourcePaths, progress);
  const checks: { name: string; passed: boolean }[] = [
    { name: 'source-identity', passed: !!session.sourceSha256 },
    { name: 'automatic-settled', passed: progress.automaticSettled },
    {
      name: 'ifc-source-count',
      passed: progress.workload.loadedIfcSources === progress.workload.ifcSources,
    },
    { name: 'no-failed-geometry-occurrences', passed: progress.workload.failed === 0 },
    {
      name: 'line-cache-persistence',
      passed:
        state.currentProjectType !== 'transmission_line' || state.lineCachePersistence !== 'failed',
    },
    { name: 'background-settled', passed: progress.backgroundSettled },
  ];
  checks.push({
    name: 'background-spatial-available',
    passed: progress.backgroundStatus !== 'failed',
  });
  let semanticDigest: string | null = null,
    pendingDigest: string | null = null,
    pendingCount: number | null = null,
    pendingSourceCount: number | null = null;
  if (snapshot) {
    const sources = new Set(snapshot.memberships.map((row) => row.sourceId)),
      owners = new Set([...snapshot.entities, ...snapshot.pending].map((row) => row.id));
    const engineering = engineeringSemanticEvidence(snapshot);
    checks.push(
      { name: 'unique-source-membership', passed: sources.size === snapshot.memberships.length },
      {
        name: 'membership-owner-exists',
        passed: snapshot.memberships.every(
          (row) => row.ownerId === null || owners.has(row.ownerId),
        ),
      },
      {
        name: 'entity-sources-exist',
        passed: snapshot.entities.every((row) => row.sourceIds.every((id) => sources.has(id))),
      },
      ...engineering.checks,
    );
    pendingCount = engineering.pendingCount;
    pendingSourceCount = engineering.pendingSourceCount;
    pendingDigest = await hash(engineering.pendingRows);
    semanticDigest = await hash(engineering.semanticRows);
  } else if (state.currentGimGraph) {
    semanticDigest = await hash(
      [...state.currentGimGraph.nodesByPath]
        .map(([id, node]) => [id, node.entityName, node.children])
        .sort(),
    );
  } else if (state.currentCbmTree) {
    semanticDigest = await hash(
      [...state.cbmNodeIndex]
        .map(([id, node]) => [id, node.entityName, node.children.map((child) => child.path)])
        .sort(),
    );
  }
  const placementDigest = state.sourceGeometry.catalog
    ? await hash(
        state.sourceGeometry.catalog.occurrences
          .map((row) => [row.id, row.devPath, row.placementMatrix])
          .sort(),
      )
    : null;
  const geometry = await geometryEvidence(state, capture);
  const baseRows = baseEvidence(state);
  const quantize = (values: number[]) => values.map((v) => Math.round(v * 1e6) / 1e6);
  const baseGeometryDigest = baseRows.length
    ? await hash(
        baseRows
          .map((row) => [row.id, quantize(row.bounds), quantize(row.matrix), row.status])
          .sort(),
      )
    : null;
  const baseArtifactDigest = baseRows.length
    ? await hash(baseRows.map((row) => [row.id, row.sha]).sort())
    : null;
  const devSources = progress.workload.devSources,
    shown = progress.workload.shown;
  const missingArtifactSha = baseRows.filter((row) => !/^[a-f0-9]{64}$/i.test(row.sha)).length;
  const duplicateArtifactIds = baseRows.length - new Set(baseRows.map((row) => row.id)).size;
  const contentEvidence = {
    scope: 'DEV-L0-GLB-artifacts',
    method: 'worker-output-or-validated-cache-sha256',
    availability: devSources ? 'available' : 'not-applicable',
    coveredOccurrences: baseRows.length,
    expectedShownOccurrences: shown,
    missingArtifactSha,
    duplicateArtifactIds,
    digest: baseArtifactDigest,
    placementFingerprint: baseGeometryDigest,
    complete:
      (devSources === 0 && shown === 0) ||
      (shown > 0 &&
        baseRows.length === shown &&
        missingArtifactSha === 0 &&
        duplicateArtifactIds === 0 &&
        baseArtifactDigest !== null &&
        baseGeometryDigest !== null),
  };
  if (state.deviceLodRuntime)
    checks.push(
      { name: 'geometry-evidence-available', passed: geometry.available },
      { name: 'finite-geometry-transforms', passed: geometry.finite },
      { name: 'represented-root-count', passed: geometry.roots === progress.workload.shown },
    );
  let cache: Record<string, unknown> | null = null;
  if (state.currentProjectId !== null) {
    const { getProjectDiagnostic } = await import('@desktop/database.js');
    const d = await getProjectDiagnostic(state.currentProjectId);
    cache = {
      sourceMatches: d.sha256 === session.sourceSha256,
      entries: d.entries_count,
      semanticValid: d.substation_semantic_cache_valid,
      linePack:
        d.project_type === 'transmission_line' ? d.line_semantic_pack_status : 'uncommitted',
      linePackAssessment:
        d.project_type === 'transmission_line' ? d.line_semantic_pack_status : 'uncommitted',
      projectTypeCommitted: d.project_type === 'transmission_line',
      linePersistence: state.lineCachePersistence,
      ifcEntries: d.ifc_entry_count,
      cachedIfc: d.cached_ifc_count,
      missingIfc: d.missing_cache_paths.length,
      parserMatches: d.parser_version_match,
    };
  }
  if (cache && state.ifc.loadedModels.size) {
    const { peekViewerRuntime } = await import('../viewer/viewerRuntime.js');
    const viewer = await peekViewerRuntime();
    cache.ifcFarHits = viewer
      ? [...state.ifc.loadedModels.values()].filter(
          (row) =>
            viewer.ctx.fragments.list.get(row.runtimeModelId)?.object.userData.ifcLodCacheHit ===
            true,
        ).length
      : 0;
  }
  checks.push(
    { name: 'session-stable', passed: state.isCurrentSession(session) },
    { name: 'cache-source-matches', passed: cache?.sourceMatches === true },
  );
  return {
    version: 'gim-runtime-evidence-v1',
    scope: 'runtime-regression-invariants-not-standard-compliance',
    projectType: state.currentProjectType,
    engineeringCoverage,
    checks,
    semanticDigest,
    semanticDigestScope: snapshot ? 'engineering-with-pending-v1' : 'format-projection-v1',
    pendingDigest,
    pendingCount,
    pendingSourceCount,
    placementDigest,
    progress,
    cache,
    catalogCacheEvidence,
    geometry,
    geometryDiagnostics,
    geometryStatuses: geometryDiagnostics.statuses,
    failedGeometryReasons,
    partialGeometryReasons,
    geometryDiagnosticScope: 'requested-templates-only',
    geometryDefects,
    stationDraw: stationDraw(state),
    geometryStructuralFingerprint: geometry.structuralFingerprint,
    contentEvidence,
    baseGeometryDigest,
    baseArtifactDigest,
    baseEvidenceCount: baseRows.length,
    sourceSha256: session.sourceSha256,
    passed: checks.every((c) => c.passed),
  };
}

function sceneWorkload(state: AppState) {
  const station = state.viewState.station,
    dev = state.deviceLodRuntime?.diagnostics;
  return {
    cbmNodes: state.cbmNodeIndex.size,
    lineNodes: state.currentGimGraph?.nodesByPath.size ?? 0,
    sources: state.engineering.snapshot?.memberships.length ?? 0,
    entities: state.engineering.snapshot?.entities.length ?? 0,
    ifcSources: state.currentIfcEntries.length,
    loadedIfcSources: station?.scene.ifcFiles ?? state.ifc.loadedModels.size,
    connectionObjects: n(
      station?.scene.receipt?.connectionObjects ??
        state.substationConnectionPreview?.diagnostics?.objects,
    ),
    occurrences: n(station?.directory.counts.occurrences ?? dev?.occurrences),
    devSources: n(station?.directory.counts.uniqueDevSources ?? dev?.uniqueDevSources),
    shown: n(station?.directory.counts.shown ?? dev?.shown),
    failed: n(station?.directory.counts.failedOccurrences ?? dev?.failedOccurrences),
    empty: n(station?.directory.counts.emptyOccurrences ?? dev?.emptyOccurrences),
    partial: n(station?.directory.counts.partialOccurrences ?? dev?.partialOccurrences),
    unsupported: n(station?.directory.counts.unsupportedOccurrences ?? dev?.unsupportedOccurrences),
    pending: n(dev?.pending),
    sourcePlacementWarnings: n(
      station?.directory.counts.sourcePlacementWarnings ?? dev?.sourcePlacementWarnings,
    ),
  };
}

function stationDraw(state: AppState) {
  const nonMesh = [...(state.viewState.station?.directory.nonMeshIfc?.values() ?? [])];
  return state.viewState.station
    ? {
        spatialOnly: nonMesh.filter((kind) => kind === 'spatial-only').length,
        planAnnotations: nonMesh.filter((kind) => kind === 'plan-annotations').length,
        receipt: state.viewState.station.scene.receipt,
        bytes: state.viewState.station.scene.bytes,
        roots: state.viewState.station.scene.devRoots,
        ifcFiles: state.viewState.station.scene.ifcFiles,
        triangles: state.viewState.station.scene.triangles,
      }
    : undefined;
}

function baseEvidence(state: AppState) {
  return (
    state.viewState.station?.directory.base ??
    state.deviceLodRuntime?.baseRepresentationEvidence?.() ??
    []
  );
}

async function cacheMissEvidence(
  state: AppState,
  failedSourcePaths: string[],
  progress: ReturnType<typeof benchmarkProgress>,
) {
  const catalogMissPaths = state.deviceLodRuntime?.catalogMissSources?.();
  const failedSourceSet = new Set(failedSourcePaths);
  const uniqueCatalogMisses = catalogMissPaths
    ? new Set(catalogMissPaths.map((path) => path.replace(/\\/g, '/').toLowerCase()))
    : null;
  const sourceFailureMissCount = uniqueCatalogMisses
    ? [...uniqueCatalogMisses].filter((path) => failedSourceSet.has(path)).length
    : 0;
  const catalogCacheEvidence = {
    available: uniqueCatalogMisses !== null,
    missCount: uniqueCatalogMisses?.size ?? null,
    sourceFailureMissCount,
    unexplainedMissCount: uniqueCatalogMisses
      ? uniqueCatalogMisses.size - sourceFailureMissCount
      : null,
    accounted: uniqueCatalogMisses
      ? progress.cache.devCatalogHits + uniqueCatalogMisses.size === progress.workload.devSources
      : false,
    missSetDigest: uniqueCatalogMisses?.size ? await hash([...uniqueCatalogMisses].sort()) : null,
  };

  return catalogCacheEvidence;
}
