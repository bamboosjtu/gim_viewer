/**
 * DEV geometry degradation contract shared by the geometry pipeline and the
 * substation inspector.
 *
 * This is deliberately a small runtime summary, not another geometry model.
 * The parsers and GLB manifest remain the source of truth; this index only
 * carries the result far enough for a user to understand why a device has no
 * visible geometry.  Keys are case-insensitive normalized DEV paths while the
 * first observed spelling is retained for display/diagnostics.
 */

export type GeometryDiagnosticStatus =
  'renderable' | 'partial' | 'empty' | 'unsupported' | 'failed';

export type GeometryDiagnosticReason =
  | 'empty-device-xml'
  | 'assembly-node-without-own-geometry'
  | 'phm-no-solidmodel'
  | 'dev-no-solidmodel'
  | 'parser-unsupported'
  | 'missing-dependency'
  | 'capacity-exceeded'
  | 'source-invalid'
  | 'parse-failed'
  | 'unknown';

export type GeometryDiagnosticSource = 'cold' | 'warm' | 'raw';
export interface GeometryRootFailure {
  modPath: string;
  rootId: number;
  dependencies: { id: number; reason: string }[];
}

export interface GeometryDiagnostic {
  dependencyFailures?: import('./sourceGeometryError.js').DevDependencyFailure[];
  sourceDiagnostics?: import('../sourceDocument.js').SourceDiagnostic[];
  devPath: string;
  status: GeometryDiagnosticStatus;
  source: GeometryDiagnosticSource;
  reason?: GeometryDiagnosticReason;
  discoveredModCount?: number;
  discoveredStlCount?: number;
  renderableModCount?: number;
  renderableStlCount?: number;
  emptySourceCount?: number;
  unsupportedSourceCount?: number;
  partialSourceCount?: number;
  unsupportedPrimitiveTypeCounts: Record<string, number>;
  failedVisibleRootCount?: number;
  failedVisibleRoots?: GeometryRootFailure[];
  simplifiedBooleans?: number;
  representationPolicy?: 'outline' | 'detailed';
  approximatedBooleans?: Record<'Union' | 'Difference' | 'Intersection', number>;
  omittedSmallParts?: number;
  omittedMaxExtentMm?: number;
  /**
   * Human-readable detail is intentionally short and non-sensitive.  It is
   * suitable for the inspector, while raw paths remain in the source tab.
   */
  detail?: string;
}

export interface GeometryDiagnosticStore {
  geometryDiagnosticsByDevPath?: Map<string, GeometryDiagnostic>;
}

export interface SerializationDiagnosticInput {
  dependencyFailures?: import('./sourceGeometryError.js').DevDependencyFailure[];
  sourceDiagnostics?: import('../sourceDocument.js').SourceDiagnostic[];
  status: 'complete' | 'partial' | 'empty' | 'unsupported';
  discoveredModCount?: number;
  discoveredStlCount?: number;
  renderableModCount?: number;
  renderableStlCount?: number;
  emptySourceCount?: number;
  unsupportedSourceCount?: number;
  partialSourceCount?: number;
  unsupportedPrimitiveTypeCounts?: Record<string, number>;
  reason?: GeometryDiagnosticReason;
  failedVisibleRootCount?: number;
  failedVisibleRoots?: GeometryRootFailure[];
  simplifiedBooleans?: number;
  representationPolicy?: 'outline' | 'detailed';
  approximatedBooleans?: Record<'Union' | 'Difference' | 'Intersection', number>;
  omittedSmallParts?: number;
  omittedMaxExtentMm?: number;
}

export interface ManifestDiagnosticInput {
  diagnostic?: string;
  status: 'glb' | 'partial' | 'empty' | 'unsupported' | 'source-invalid';
}

export function normalizeGeometryDiagnosticPath(path: string): string {
  const normalized = path.trim().replace(/\\/g, '/');
  if (!normalized) return '';
  return normalized.replace(/^(?:\.\/)+/, '');
}

function diagnosticKey(path: string): string {
  return normalizeGeometryDiagnosticPath(path).toLowerCase();
}

function statusFromSerialization(
  status: SerializationDiagnosticInput['status'],
): GeometryDiagnosticStatus {
  switch (status) {
    case 'complete':
      return 'renderable';
    case 'partial':
      return 'partial';
    case 'unsupported':
      return 'unsupported';

    case 'empty':
      return 'empty';
  }
}

function statusFromManifest(status: ManifestDiagnosticInput['status']): GeometryDiagnosticStatus {
  switch (status) {
    case 'glb':
      return 'renderable';
    case 'partial':
      return 'partial';
    case 'empty':
      return 'empty';
    case 'unsupported':
      return 'unsupported';
    case 'source-invalid':
      return 'failed';
  }
}

function defaultDetail(status: GeometryDiagnosticStatus): string | undefined {
  switch (status) {
    case 'partial':
      return '部分几何可渲染；其余来源或 primitive 已降级。';
    case 'empty':
      return '没有可渲染几何来源；可能是空 XML、空 PHM 或装配节点自身无几何。';
    case 'unsupported':
      return '源文件存在，但当前几何解析器不支持其类型。';
    case 'failed':
      return '几何加载或解析失败；已隔离该 DEV，不影响其它设备。';
    case 'renderable':
      return undefined;
  }
}

function serializationDetail(
  input: SerializationDiagnosticInput,
  status: GeometryDiagnosticStatus,
) {
  const failure = input.dependencyFailures?.[0];
  return (
    [
      failure &&
        (failure.reason === 'missing-dependency'
          ? '部分几何引用缺失。'
          : '部分几何来源读取或解析失败。'),
      input.sourceDiagnostics?.length && '来源字段有歧义或矩阵无效，已降级浏览，位置待确认。',
    ]
      .filter(Boolean)
      .join('') || defaultDetail(status)
  );
}

export function diagnosticFromSerialization(
  devPath: string,
  input: SerializationDiagnosticInput,
  source: Exclude<GeometryDiagnosticSource, 'raw'> = 'cold',
): GeometryDiagnostic {
  const status = statusFromSerialization(input.status);
  const detail = serializationDetail(input, status);
  return {
    ...(input.dependencyFailures?.length ? { dependencyFailures: input.dependencyFailures } : {}),
    ...(input.sourceDiagnostics?.length ? { sourceDiagnostics: input.sourceDiagnostics } : {}),
    devPath: normalizeGeometryDiagnosticPath(devPath),
    status,
    source,
    ...(input.reason ? { reason: input.reason } : {}),
    ...(input.discoveredModCount != null ? { discoveredModCount: input.discoveredModCount } : {}),
    ...(input.discoveredStlCount != null ? { discoveredStlCount: input.discoveredStlCount } : {}),
    ...(input.renderableModCount != null ? { renderableModCount: input.renderableModCount } : {}),
    ...(input.renderableStlCount != null ? { renderableStlCount: input.renderableStlCount } : {}),
    ...(input.emptySourceCount != null ? { emptySourceCount: input.emptySourceCount } : {}),
    ...(input.unsupportedSourceCount != null
      ? { unsupportedSourceCount: input.unsupportedSourceCount }
      : {}),
    ...(input.partialSourceCount != null ? { partialSourceCount: input.partialSourceCount } : {}),
    unsupportedPrimitiveTypeCounts: { ...(input.unsupportedPrimitiveTypeCounts ?? {}) },
    failedVisibleRootCount: input.failedVisibleRootCount,
    failedVisibleRoots: input.failedVisibleRoots?.map((root) => ({
      ...root,
      dependencies: root.dependencies.map((dep) => ({ ...dep })),
    })),
    simplifiedBooleans: input.simplifiedBooleans,
    representationPolicy: input.representationPolicy,
    approximatedBooleans: input.approximatedBooleans
      ? { ...input.approximatedBooleans }
      : undefined,
    omittedSmallParts: input.omittedSmallParts,
    omittedMaxExtentMm: input.omittedMaxExtentMm,
    ...(detail ? { detail } : {}),
  };
}

export function diagnosticFromManifest(
  devPath: string,
  input: ManifestDiagnosticInput,
): GeometryDiagnostic {
  if (input.status === 'source-invalid')
    return diagnosticForFailure(devPath, 'source-invalid', 'warm', input.diagnostic);
  const status = statusFromManifest(input.status);
  return {
    devPath: normalizeGeometryDiagnosticPath(devPath),
    status,
    source: 'warm',
    unsupportedPrimitiveTypeCounts: {},
    ...(defaultDetail(status) ? { detail: defaultDetail(status) } : {}),
  };
}

export function diagnosticForFailure(
  devPath: string,
  reason: GeometryDiagnosticReason = 'parse-failed',
  source: GeometryDiagnosticSource = 'raw',
  detail?: string,
): GeometryDiagnostic {
  return {
    devPath: normalizeGeometryDiagnosticPath(devPath),
    status: 'failed',
    source,
    reason,
    unsupportedPrimitiveTypeCounts: {},
    detail: detail ?? defaultDetail('failed'),
  };
}

/** User-facing explanation; the full source evidence stays in diagnostic.detail. */
export function geometryDiagnosticSummary(diagnostic: GeometryDiagnostic): string {
  if (diagnostic.reason === 'source-invalid')
    return '源模型几何异常，已跳过渲染。属性和来源信息仍可查看。';
  return `${geometryStatusLabel(diagnostic.status)}${diagnostic.reason ? `：${geometryReasonLabel(diagnostic.reason)}` : ''}${diagnostic.detail ? `；${diagnostic.detail}` : ''}`;
}

export function setGeometryDiagnostic(
  store: GeometryDiagnosticStore,
  diagnostic: GeometryDiagnostic,
): void {
  const normalizedPath = normalizeGeometryDiagnosticPath(diagnostic.devPath);
  if (!normalizedPath) return;
  if (!store.geometryDiagnosticsByDevPath) {
    store.geometryDiagnosticsByDevPath = new Map<string, GeometryDiagnostic>();
  }
  store.geometryDiagnosticsByDevPath.set(diagnosticKey(normalizedPath), {
    ...diagnostic,
    devPath: normalizedPath,
    unsupportedPrimitiveTypeCounts: { ...diagnostic.unsupportedPrimitiveTypeCounts },
  });
}

export function getGeometryDiagnostic(
  store: GeometryDiagnosticStore,
  devPath: string | undefined,
): GeometryDiagnostic | undefined {
  if (!devPath) return undefined;
  const entries = store.geometryDiagnosticsByDevPath;
  const key = diagnosticKey(devPath),
    exact = entries?.get(key);
  if (exact || key.includes('/')) return exact;
  // CBM equipment references may be bare filenames. Join only a unique
  // current diagnostic; custom archive directories never become DEV/ aliases.
  const matches = [...(entries?.entries() ?? [])].filter(([path]) => path.split('/').pop() === key);
  return matches.length === 1 ? matches[0][1] : undefined;
}

export function geometryStatusLabel(status: GeometryDiagnosticStatus): string {
  switch (status) {
    case 'renderable':
      return '可渲染';
    case 'partial':
      return '部分可渲染';
    case 'empty':
      return '无可渲染几何';
    case 'unsupported':
      return '当前解析器不支持';
    case 'failed':
      return '加载失败（已隔离）';
  }
}

export function geometryReasonLabel(reason: GeometryDiagnosticReason): string {
  switch (reason) {
    case 'empty-device-xml':
      return 'EMPTY_DEVICE_XML 空设备源';
    case 'assembly-node-without-own-geometry':
      return '装配节点无自有几何';
    case 'phm-no-solidmodel':
      return 'PHM 未声明 SOLIDMODEL';
    case 'dev-no-solidmodel':
      return 'DEV 未声明可达 SOLIDMODEL';
    case 'parser-unsupported':
      return '几何类型暂不支持';
    case 'missing-dependency':
      return '几何依赖缺失';
    case 'capacity-exceeded':
      return '几何编译容量或预算超限';
    case 'source-invalid':
      return '源几何异常，禁止渲染';
    case 'parse-failed':
      return '几何解析失败';
    case 'unknown':
      return '未分类';
  }
}
