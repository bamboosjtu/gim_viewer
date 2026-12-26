import {
  SourceMatrixDecoder,
  type MatrixReadMode,
} from "../parser/sourceMatrix.js";
import type { SourceDocument } from "../source/sourceDocuments.js";
import { sourceScalar } from "../source/sourceDocument.js";
import {
  composePlacement,
  identityPlacement,
  isUsableAffineMatrix,
} from "./affineMatrix.js";
import type { SourceGeometryOccurrenceCatalog } from "./geometryOccurrences.js";

/** Both traversals process parents first. Delay only undecidable rotations and
 * their descendants so a later sibling can supply evidence without rereading. */
export class CbmPlacements {
  private readonly decoder: SourceMatrixDecoder;
  private deferred?: Set<number[]>;
  private readonly work: Array<() => void> = [];

  constructor(
    private readonly catalog: SourceGeometryOccurrenceCatalog,
    mode?: MatrixReadMode,
  ) {
    this.decoder = new SourceMatrixDecoder({ mode });
  }

  private read(doc: SourceDocument | undefined, sourceContextId: string) {
    if (!doc) return identityPlacement;
    const field = sourceScalar(doc, "TRANSFORMMATRIX");
    if (field.status === "ambiguous") {
      this.catalog.diagnostics.push({
        sourceContextId,
        documentPath: doc.path,
        reason: "invalid-source-matrix",
        field: "TRANSFORMMATRIX",
        values: field.fields.map((f) => f.value),
        lines: field.fields.flatMap((f) => (f.line == null ? [] : [f.line])),
      });
      return identityPlacement;
    }
    if (!field.value.trim()) return identityPlacement;
    const matrix = this.decoder.read(field.value);
    if (matrix) return matrix;
    this.catalog.diagnostics.push({
      sourceContextId,
      documentPath: doc.path,
      reason: "invalid-source-matrix",
    });
    return identityPlacement;
  }

  place(
    doc: SourceDocument | undefined,
    parent: number[],
    context: string,
  ): number[] {
    const path = doc?.path ?? "";
    const previous = this.decoder.evidence.ambiguous;
    const local = this.read(doc, context);
    if (
      previous === this.decoder.evidence.ambiguous &&
      !this.deferred?.has(parent)
    )
      return this.compose(parent, local, context, path);
    const output: number[] = [];
    (this.deferred ??= new Set()).add(output);
    this.work.push(() =>
      output.push(...this.compose(parent, local, context, path)),
    );
    return output;
  }

  private compose(
    parent: number[],
    local: readonly number[],
    sourceContextId: string,
    documentPath: string,
  ) {
    const result = composePlacement(parent, local);
    if (isUsableAffineMatrix(result)) return result;
    this.catalog.diagnostics.push({
      sourceContextId,
      documentPath,
      reason: "invalid-cumulative-matrix",
    });
    return identityPlacement.slice();
  }

  finish() {
    this.catalog.matrixLayout = this.decoder.finish();
    this.catalog.matrixEvidence = this.decoder.evidence;
    for (const run of this.work) run();
  }
}
