import type { GeometrySourceAddress } from "@gim/gim-sdk/geometry";

export interface DevProbePart {
  templateId: number;
  address: GeometrySourceAddress;
  positions: Float32Array;
  normals: Float32Array;
  indices?: Uint16Array | Uint32Array;
  /** Column-major placement into the selected CBM occurrence, Z-up millimetres. */
  matrix: readonly number[];
  sourceId: string;
  color?: number;
}

/** Several placements may hold the same local mesh; transfer its backing store once. */
export function devProbeTransferList(parts: DevProbePart[]): ArrayBuffer[] {
  const buffers = new Set<ArrayBuffer>();
  for (const part of parts) {
    for (const view of [part.positions, part.normals, part.indices]) {
      if (view?.buffer instanceof ArrayBuffer) buffers.add(view.buffer);
    }
  }
  return Array.from(buffers);
}

export interface DevProbeData {
  parts: DevProbePart[];
  diagnostics: string[];
  sourceSha256: string;
  rootCbm: string;
  counts: {
    placements: number;
    leaves: number;
    compiledLeaves: number;
    empty: number;
    unavailable: number;
  };
}
