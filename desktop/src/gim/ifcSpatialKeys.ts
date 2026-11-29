export function normalizeGuid(value: string): string {
  return value.trim();
}

export function normalizeModelId(value: string): string {
  const base = normalizePath(value).split('/').pop() || value;
  return base.replace(/\.ifc$/i, '').toLowerCase();
}

export function normalizePath(value: string): string {
  return value.replace(/\\/g, '/');
}

export function spatialKey(modelId: string, expressId: number): string {
  return `ifc:${normalizeModelId(modelId)}:spatial:${expressId}`;
}

export function objectKey(modelId: string, expressId: number): string {
  return `ifc:${normalizeModelId(modelId)}:object:${expressId}`;
}
