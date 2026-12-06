/** Geometry-facing compatibility entry; the format-neutral checks live in parser/shared. */
export { isUsableAffineMatrix } from "../parser/affineMatrix.js";
export { composePlacement } from "../shared/matrix.js";

export const identityPlacement = Object.freeze([
  1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1,
]);
