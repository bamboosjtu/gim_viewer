export interface IfcDetailId {
  expressId: number;
  globalId: string;
}
export interface IfcDetailPart {
  geometryId: number;
  matrix: number[];
  color: [number, number, number, number];
}
export interface IfcDetailReply {
  meshes: Map<
    number,
    { vertices: Float32Array<ArrayBuffer>; indices: Uint32Array<ArrayBuffer> }
  >;
  objects: Array<IfcDetailId & { parts: IfcDetailPart[]; error?: string }>;
}
export type DetailInput = { id: number } & (
  | {
      type: "open";
      bytes: ArrayBuffer;
      wasmUrl: string;
      lod: 1 | 2;
      colorMode?: import("@gim/gim-primitives/geometry/stationPalette.js").StationColorMode;
    }
  | { type: "objects"; objects: IfcDetailId[] }
);
