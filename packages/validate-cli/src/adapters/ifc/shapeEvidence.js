// Column-major IFC placements are in metres (Y-up). Reports use millimetres (Z-up).
const toReport = [1000, 0, 0, 0, 0, 0, 1000, 0, 0, -1000, 0, 0, 0, 0, 0, 1];
const fromReport = [
  0.001, 0, 0, 0, 0, 0, -0.001, 0, 0, 0.001, 0, 0, 0, 0, 0, 1,
];
function multiply(a, b) {
  return Array.from({ length: 16 }, (_, n) => {
    const row = n % 4,
      col = n - row;
    return (
      a[row] * b[col] +
      a[4 + row] * b[col + 1] +
      a[8 + row] * b[col + 2] +
      a[12 + row] * b[col + 3]
    );
  });
}
function inverse(m) {
  if (
    m?.length !== 16 ||
    !m.every(Number.isFinite) ||
    m[3] ||
    m[7] ||
    m[11] ||
    m[15] !== 1
  )
    return;
  const [a, d, g, , b, e, h, , c, f, i, , x, y, z] = m;
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  if (!det || !Number.isFinite(det)) return;
  const n = [
    e * i - f * h,
    f * g - d * i,
    d * h - e * g,
    0,
    c * h - b * i,
    a * i - c * g,
    b * g - a * h,
    0,
    b * f - c * e,
    c * d - a * f,
    a * e - b * d,
    0,
    0,
    0,
    0,
    1,
  ];
  for (let k = 0; k < 12; k++) n[k] /= det;
  for (let r = 0; r < 3; r++)
    n[12 + r] = -(n[r] * x + n[4 + r] * y + n[8 + r] * z);
  return n.every(Number.isFinite) ? n : undefined;
}
function localBounds(part) {
  const { vertices, indices } = part;
  if (indices.some((i) => i >= vertices.length / 6)) return null;
  const min = [Infinity, Infinity, Infinity],
    max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < vertices.length; i += 6) {
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], vertices[i + axis]);
      max[axis] = Math.max(max[axis], vertices[i + axis]);
    }
  }
  return min.every(Number.isFinite) && max.every(Number.isFinite)
    ? { min, max }
    : null;
}

function placedBounds(box, matrix) {
  const min = matrix.slice(12, 15),
    max = [...min];
  for (let r = 0; r < 3; r++)
    for (let c = 0; c < 3; c++) {
      const lo = box.min[c] * matrix[4 * c + r],
        hi = box.max[c] * matrix[4 * c + r];
      min[r] += Math.min(lo, hi);
      max[r] += Math.max(lo, hi);
    }
  return min.every(Number.isFinite) && max.every(Number.isFinite)
    ? { min, max }
    : null;
}

export function shapeEvidence(
  object,
  sourceVersion,
  frame,
  rawParts,
  diagnostics,
  emptyEvidence,
) {
  let transform = toReport;
  if (frame.kind === "coordination-applied") {
    const restore = inverse(frame.coordinationMatrix);
    transform = restore && multiply(toReport, restore);
  }
  const parts = [],
    bounds = new Map(),
    min = [Infinity, Infinity, Infinity],
    max = [-Infinity, -Infinity, -Infinity];
  const { sourcePath, modelId, expressId, globalId } = object;
  const address = {
    format: "ifc",
    sourceVersion,
    sourcePath,
    modelId,
    expressId,
    globalId,
    rootOccurrence: JSON.stringify([modelId, expressId]),
    assemblyPath: "",
  };
  if (!transform) diagnostics.push({ message: "IFC 坐标恢复矩阵不可用" });
  else
    for (const p of rawParts) {
      const key = p.geometryId ?? p;
      if (!bounds.has(key)) bounds.set(key, localBounds(p));
      const local = bounds.get(key);
      const placed =
        local && inverse(p.matrix) && multiply(transform, p.matrix);
      const box = placed && placedBounds(local, placed);
      if (!box) {
        diagnostics.push({
          ordinal: p.ordinal,
          message: "IFC 分件坐标、放置或索引不可用",
        });
        continue;
      }
      for (let r = 0; r < 3; r++) {
        min[r] = Math.min(min[r], box.min[r]);
        max[r] = Math.max(max[r], box.max[r]);
      }
      parts.push({
        address: { ...address, partIndex: p.ordinal, geometryId: p.geometryId },
        matrix: multiply(placed, fromReport),
        quality: "source-derived",
      });
    }
  const availability = diagnostics.length
    ? parts.length
      ? "partial"
      : "unavailable"
    : parts.length
      ? "available"
      : emptyEvidence
        ? "empty"
        : "unknown";
  if (availability === "unknown")
    diagnostics.push({
      code: "ifc-no-evaluated-parts",
      message: "后端未返回分件，缺少空表示证据",
    });
  const range =
    availability === "available"
      ? {
          coverage: "conservative",
          bounds: { min, max, unit: "mm", quality: "mesh-derived" },
        }
      : { coverage: availability === "empty" ? "empty" : "unknown" };
  return {
    availability,
    frame,
    emptyEvidence,
    range,
    diagnostics,
    parts,
    unit: "mm",
  };
}
