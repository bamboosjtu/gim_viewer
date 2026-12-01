/** Source product geometry accepted by the patrol compiler. Positions and normals are interleaved. */
export interface PatrolMeshPart {
  sourcePartIndex?: number;
  sourceTriangles?: number[];
  geometryId?: number;
  vertices: Float32Array;
  indices: Uint32Array;
  matrix: number[];
  color: number[];
}

export interface PatrolDoorMesh {
  ifcType: string;
  parts: PatrolMeshPart[];
}
