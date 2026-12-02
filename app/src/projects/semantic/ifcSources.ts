import {
  createIfcModelId,
  ENGINEERING_EVIDENCE_FIELDS,
  parseIfcModel,
  parseIfcModelSegments,
  type IfcSpatialNode,
  type IfcSpatialObject,
  type SpatialModelSummary,
} from "@gim/gim-sdk/source";
import type { IfcTextSegments } from "./ifcTextSegments";

type ReadText = (path: string) => Promise<string | null | undefined>;
type ReadSegments = (path: string) => Promise<IfcTextSegments> | undefined;

function checkCurrent(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException("工程已关闭", "AbortError");
}

function unavailable(
  modelId: string,
  entryPath: string,
  error: unknown,
): SpatialModelSummary {
  return {
    modelId,
    entryPath,
    spatialEntityCount: 0,
    objectCount: 0,
    containedObjectCount: 0,
    resourceCount: 0,
    propertyValueCount: 0,
    quantityValueCount: 0,
    objectsWithProperties: 0,
    objectsWithMaterials: 0,
    parseError: error instanceof Error ? error.message : String(error),
  };
}

function emptyData(segments: readonly string[]) {
  if (!/^\s*ISO-10303-21;/i.test(segments[0] ?? "")) return false;
  let afterData = false;
  for (const segment of segments) {
    if (/\bDATA\s*;\s*ENDSEC\s*;/i.test(segment)) return true;
    if (afterData && /^\s*ENDSEC\s*;/i.test(segment)) return true;
    if (/\S/.test(segment)) afterData = /\bDATA\s*;\s*$/i.test(segment);
  }
  return false;
}

async function scanSource(
  entry: { modelId: string; path: string },
  readText: ReadText,
  signal?: AbortSignal,
  readSegments?: ReadSegments,
) {
  const segmented = await readSegments?.(entry.path);
  const parts = segmented?.segments ?? [(await readText(entry.path)) ?? ""];
  checkCurrent(signal);
  if (!parts[0]) throw Error("无法读取 IFC 内容或条目为空");
  const result = segmented
    ? parseIfcModelSegments(
        entry,
        parts,
        segmented.sourceBytes,
        undefined,
        ENGINEERING_EVIDENCE_FIELDS,
      )
    : parseIfcModel(
        entry,
        parts[0],
        undefined,
        undefined,
        ENGINEERING_EVIDENCE_FIELDS,
      );
  if (!result.profile.rawEntityCount && !emptyData(parts))
    throw Error("未读到可辨认的 IFC STEP 记录");
  return result;
}

/** Called in the semantic Worker. Only one IFC source text is retained at a time. */
export async function collectMobileIfc(
  paths: readonly string[],
  readText: ReadText,
  signal?: AbortSignal,
  readSegments?: ReadSegments,
) {
  const objects: IfcSpatialObject[] = [];
  const nodes: IfcSpatialNode[] = [];
  const models: SpatialModelSummary[] = [];
  const entries = paths.map((path) => ({
    path,
    modelId: createIfcModelId(path),
  }));
  const counts = new Map<string, number>();
  for (const { modelId } of entries)
    counts.set(modelId, (counts.get(modelId) ?? 0) + 1);
  for (const entry of entries) {
    checkCurrent(signal);
    try {
      if (counts.get(entry.modelId)! > 1)
        throw Error("IFC 来源路径对应多个同一模型标识");
      const result = await scanSource(entry, readText, signal, readSegments);
      models.push(result.summary);
      for (const object of result.objects) objects.push(object);
      for (const node of result.spatialEntities) nodes.push(node);
    } catch (error) {
      checkCurrent(signal);
      models.push(unavailable(entry.modelId, entry.path, error));
    }
  }
  return { objects, models, nodes };
}
