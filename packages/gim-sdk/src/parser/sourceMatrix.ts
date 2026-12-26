import { isUsableAffineMatrix } from "./affineMatrix.js";

export type MatrixLayout = "a3-21-example" | "project-column-major";
export type MatrixReadMode = "auto" | MatrixLayout;
export interface SourceMatrixPolicy {
  readonly mode?: MatrixReadMode;
  /** Evidence from the enclosing assembly, used only for undecidable matrices. */
  readonly inherited?: MatrixLayout;
}
export interface MatrixEvidence {
  project: number;
  appendix: number;
  ambiguous: number;
  invalid: number;
}

const project = "project-column-major";
const appendix = "a3-21-example";
function transpose(v: number[]) {
  return [
    v[0],
    v[4],
    v[8],
    v[12],
    v[1],
    v[5],
    v[9],
    v[13],
    v[2],
    v[6],
    v[10],
    v[14],
    v[3],
    v[7],
    v[11],
    v[15],
  ];
}
function noTranslation(v: number[]) {
  return (
    Math.abs(v[12]) <= 1e-6 &&
    Math.abs(v[13]) <= 1e-6 &&
    Math.abs(v[14]) <= 1e-6
  );
}
function symmetric(v: number[]) {
  return (
    v[1] === v[4] &&
    v[2] === v[8] &&
    v[6] === v[9] &&
    v[3] === v[12] &&
    v[7] === v[13] &&
    v[11] === v[14]
  );
}

/** One evidence scope per CBM traversal or assembly document. Never mutates
 * input arrays. Finish before consuming any undecidable rotations. */
export class SourceMatrixDecoder {
  readonly evidence: MatrixEvidence = {
    project: 0,
    appendix: 0,
    ambiguous: 0,
    invalid: 0,
  };
  private pending?: number[][];
  constructor(private readonly policy: SourceMatrixPolicy = {}) {}

  get layout(): MatrixLayout {
    const { mode, inherited } = this.policy;
    if (mode && mode !== "auto") return mode;
    if (this.evidence.project) return project;
    return this.evidence.appendix ? appendix : (inherited ?? project);
  }

  read(raw: string): number[] | undefined {
    const parts = raw.split(",");
    if (parts.length !== 16 || !parts.every((part) => part.trim()))
      return this.reject();
    return this.decode(parts.map(Number));
  }

  private reject(): undefined {
    this.evidence.invalid++;
    return undefined;
  }

  decode(values: number[]): number[] | undefined {
    const mode = this.policy.mode;
    if (mode && mode !== "auto") {
      if (values.length !== 16) return this.reject();
      const output = mode === project ? values : transpose(values);
      return isUsableAffineMatrix(output) ? output : this.reject();
    }
    // Native export hot path: validate once, never allocate a transposed copy.
    if (isUsableAffineMatrix(values)) {
      if (!noTranslation(values)) this.evidence.project++;
      else if (!symmetric(values)) {
        this.evidence.ambiguous++;
        const copy = values.slice();
        (this.pending ??= []).push(copy);
        return copy;
      }
      return values;
    }
    if (values.length !== 16 || !noTranslation(values)) return this.reject();
    const converted = transpose(values);
    if (!isUsableAffineMatrix(converted)) return this.reject();
    this.evidence.appendix++;
    return converted;
  }

  finish(): MatrixLayout {
    const layout = this.layout;
    if (this.pending && layout === appendix) {
      for (const m of this.pending) {
        const candidate = transpose(m);
        if (isUsableAffineMatrix(candidate)) m.splice(0, 16, ...candidate);
      }
    }
    this.pending = undefined;
    return layout;
  }
}
