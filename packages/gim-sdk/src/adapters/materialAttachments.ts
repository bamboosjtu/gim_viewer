import type { ObjectEvidence } from "../semantic/types.js";
import type { SourceRecord } from "../shared/sourceRecord.js";
import type { createValueReader } from "./evidenceReader.js";

/** Reuse the per-occurrence property index. Instance IDs can disprove a
 * proposed join, never substitute for a physical occurrence edge. */
export function readMaterialAttachment(
  source: SourceRecord,
  row: ObjectEvidence,
  values: ReturnType<typeof createValueReader>,
) {
  if (
    row.standardClasses?.some((t) => t.kind === "material") ||
    /^(?:OTHERS?)?$/i.test(source.source_type)
  ) {
    const identity = values(["实物ID"]);
    if (identity.length) row.materialIds = identity.map((p) => p.value.trim());
  }
  if (!source.parent) return;
  const parents = values(["上级实物ID"]);
  const quantity = values(["计量边界", "计量说明", "计量方式"]);
  const separatelyCounted = values(["独立计量", "是否独立计量"]);
  if (parents.length || quantity.length || separatelyCounted.length)
    row.materialAttachment = {
      declaredParents: parents.map((p) => p.value.trim()),
      quantity,
      separatelyCounted,
    };
}
