import {
  SubstationSpatialIndexBuilder,
  type SubstationSpatialIndex,
  type SubstationSpatialIndexObserver,
} from '../ifcSpatialParser.js';
import type { CbmNode, FileDevEntry, IfcEntry } from '../types.js';

export function buildSubstationSpatialIndexFromTexts(
  sources: Array<{ entry: IfcEntry; text: string | null }>,
  cbmTree: CbmNode | null,
  fileDevRelations: FileDevEntry[] = [],
  observer?: SubstationSpatialIndexObserver,
  eagerPropertyNames: readonly string[] = [],
): SubstationSpatialIndex {
  const builder = new SubstationSpatialIndexBuilder(
    cbmTree,
    fileDevRelations,
    observer,
    eagerPropertyNames,
  );
  for (const source of sources) builder.addIfcModel(source.entry, source.text);
  return builder.finalize();
}
