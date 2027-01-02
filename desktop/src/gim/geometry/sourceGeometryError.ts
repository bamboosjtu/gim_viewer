export class InvalidDevGeometryError extends Error {
  constructor(
    readonly devPath: string,
    readonly reason: string,
    readonly sourceEvidence?: string,
    readonly source: 'cold' | 'warm' = 'cold',
  ) {
    super(`DEV 几何无效，拒绝导出 GLB: ${devPath}: ${reason}`);
    this.name = 'InvalidDevGeometryError';
  }
}

export class MissingDevDependencyError extends Error {
  constructor(
    readonly devPath: string,
    message: string,
    readonly sourceEvidence: string,
  ) {
    super(message);
    this.name = 'MissingDevDependencyError';
  }
  static forPath(devPath: string, missingPath: string, kind: 'DEV' | 'PHM' | 'MOD' | 'GL' | 'STL') {
    return new MissingDevDependencyError(
      devPath,
      `${kind} 文件不存在: ${missingPath}`,
      `source-reference-missing-v1: ${kind}:${missingPath}`,
    );
  }
}

export type GeometryFailureKind =
  'source-invalid' | 'missing-dependency' | 'capacity-exceeded' | 'parse-failed';

export interface DevDependencyFailure {
  path: string;
  reason: 'missing-dependency' | 'parse-failed' | 'capacity-exceeded';
  message: string;
  evidence?: string;
}

/** XML decoding wraps loader errors. Keep cancellation and quota failures intact. */
function guardDependencyError(error: unknown) {
  for (let depth = 0; error && depth < 4; depth++) {
    const { name, cause, code, message } = error as {
      name?: string;
      cause?: unknown;
      code?: string;
      message?: string;
    };
    const detail = typeof error === 'string' ? error : (message ?? '');
    if (
      name === 'AbortError' ||
      error instanceof RangeError ||
      error instanceof InvalidDevGeometryError ||
      (code &&
        ['SOURCE_CHANGED', 'SESSION_SUPERSEDED', 'CANCELLED', 'RESOURCE_LIMIT'].includes(code)) ||
      /超过安全上限|超过资源上限|递归深度超过/.test(detail)
    )
      throw error instanceof Error
        ? error
        : Object.assign(Error(detail), { name: name ?? 'Error', code });
    error = cause;
  }
}

export function recordDependencyFailure(
  target: { dependencyFailures?: DevDependencyFailure[] },
  path: string,
  error: unknown,
) {
  guardDependencyError(error);
  if (geometryFailureKind(error) === 'capacity-exceeded') throw error;
  const rows = (target.dependencyFailures ??= []);
  if (rows.length >= 64) return;
  if (error instanceof MissingDevDependencyError)
    rows.push({
      path,
      reason: 'missing-dependency',
      message: error.message,
      evidence: error.sourceEvidence,
    });
  else rows.push({ path, reason: 'parse-failed', message: String(error).slice(0, 512) });
}

export function dependencyError(dev: string, failure: DevDependencyFailure): Error {
  if (failure.reason === 'missing-dependency' && failure.evidence)
    return new MissingDevDependencyError(dev, failure.message, failure.evidence);
  const kind = failure.path.split('.').pop()?.toUpperCase();
  return Error(`DEV ${dev} 内 ${kind} 加载失败: ${failure.path} · ${failure.message}`);
}

export function geometryFailureKind(error: unknown): GeometryFailureKind {
  if (error instanceof MissingDevDependencyError) return 'missing-dependency';
  if (error instanceof InvalidDevGeometryError && error.sourceEvidence) return 'source-invalid';
  // The coordinate-precision guard is a representation limit. Without independent
  // source evidence it does not establish malformed input or a parser defect.
  if (
    error instanceof InvalidDevGeometryError &&
    /^insufficient-float32-coordinate-precision/.test(error.reason)
  )
    return 'capacity-exceeded';
  if ((error as { geometryKind?: unknown })?.geometryKind === 'capacity-exceeded')
    return 'capacity-exceeded';
  let message = '',
    current = error;
  for (let depth = 0; depth < 4 && current; depth++) {
    if (typeof current === 'string' || current instanceof Error) {
      message += ` ${String(current)}`;
    } else if (
      typeof current === 'object' &&
      'message' in current &&
      typeof current.message === 'string'
    )
      message += ` ${current.message}`;
    current = (current as { cause?: unknown }).cause;
  }
  if (
    /DEV split.*(?:budget|reservation|exceeds)|reserved output budget|compiled result exceeds|GLB.*(?:quota|limit)|out of memory|allocation failed/i.test(
      message,
    )
  )
    return 'capacity-exceeded';
  return 'parse-failed';
}
