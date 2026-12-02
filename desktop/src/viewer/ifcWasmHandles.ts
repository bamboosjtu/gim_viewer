import type { FlatMesh } from 'web-ifc';

/** Bindings return either an embind owner or a borrowed JS value. Only owners expose delete. */
function ownsWasmHandle(value: object): value is { delete(): void } {
  return 'delete' in value && typeof value.delete === 'function';
}

export function releaseIfcVector(value: object) {
  if (ownsWasmHandle(value)) value.delete();
}

export function releaseIfcFlatMesh(mesh: FlatMesh) {
  if (typeof mesh.delete === 'function') mesh.delete();
  else releaseIfcVector(mesh.geometries);
}
