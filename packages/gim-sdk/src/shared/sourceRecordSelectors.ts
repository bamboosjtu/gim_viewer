import type { SourceRecord } from "./sourceRecord.js";

export function engineeringSourceRecords(
  graph: {
    records: readonly SourceRecord[];
    attributeRecords?: readonly SourceRecord[];
  },
  extra: readonly SourceRecord[] = [],
): SourceRecord[] {
  return [...graph.records, ...(graph.attributeRecords ?? []), ...extra];
}
