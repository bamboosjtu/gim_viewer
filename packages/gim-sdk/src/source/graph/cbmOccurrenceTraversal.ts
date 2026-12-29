import type { CbmOccurrence } from "../sourceGraph.js";
import { sourceFields } from "../sourceDocument.js";
import { cbmRelationKind } from "../sourceComposition.js";
import type { SourceDocument } from "../sourceDocuments.js";
import type { SourceRecord } from "../sourceEvidence.js";
import { expandDevOccurrences } from "./devOccurrenceExpansion.js";
import type { PhysicalScope } from "./physicalScopeIndex.js";
import type { SourceGraphContext } from "./sourceGraphContext.js";
import {
  objectFields,
  updateSourceNames,
  countReferenceKeys,
  occurrenceEdgeKey,
} from "./sourceRecordEvidence.js";

export async function visitCbmOccurrence(
  context: SourceGraphContext,
  path: string,
  id: string,
  parentId: string | null,
  viaField: string,
  ancestors: Set<string>,
  physicalScopes: PhysicalScope[],
  depth: number,
): Promise<void> {
  const { result, options, resolve, edgesFor, prefetch } = context;
  if (!context.check(depth, id, path)) return;
  if (ancestors.has(path)) {
    result.diagnostics.push({ kind: "cycle", source: id });
    return;
  }
  let doc: SourceDocument;
  try {
    doc = await context.document(path);
  } catch (error) {
    if (
      parentId === null ||
      options.signal?.aborted ||
      (error as Error)?.name === "AbortError" ||
      /Engineering source unavailable/.test(String(error))
    )
      throw error;
    result.diagnostics.push({ kind: "read-failed", source: path });
    return;
  }
  const edges = edgesFor(doc, /^(?:SUBSYSTEM\d*|SUBDEVICE\d+)$/i).filter((p) =>
    /\.cbm$/i.test(p.value),
  );
  const pointers = sourceFields(doc, "OBJECTMODELPOINTER");
  prefetch(doc, [...pointers.filter((p) => /\.dev$/i.test(p.value)), ...edges]);
  const node = declareOccurrence(context, doc, id, path, parentId, viaField);
  const omp = context.scalar(doc, "OBJECTMODELPOINTER");
  const scopes = omp
    ? await bindObjectModel(
        context,
        node,
        doc,
        physicalScopes,
        pointers.length === 1 ? pointers[0].line : undefined,
        depth,
        omp,
      )
    : physicalScopes;
  if (!scopes) return;
  for (const field of edgesFor(doc, /^(?:IFCFILE|IFC\d+)$/i).filter(
    (p) => p.value,
  ))
    resolve(path, field.keys[0], field.value);
  const next = new Set(ancestors);
  next.add(path);
  const edgeCounts = countReferenceKeys(edges);
  for (let i = 0; !context.exhausted && i < edges.length; i++) {
    if (i > 0 && i % 128 === 0) prefetch(doc, edges, i);
    const field = edges[i];
    const child = resolve(path, field.keys[0], field.value);
    const edgeId = occurrenceEdgeKey(field, edgeCounts);
    if (child)
      await visitCbmOccurrence(
        context,
        child,
        `${id}/${edgeId}:${child}`,
        id,
        field.keys[0],
        next,
        scopes,
        depth + 1,
      );
  }
}

function declareOccurrence(
  context: SourceGraphContext,
  doc: SourceDocument,
  id: string,
  path: string,
  parentId: string | null,
  viaField: string,
): CbmOccurrence {
  const entityName = context.scalar(doc, "ENTITYNAME")?.trim() || undefined;
  // Read the scalar association even when no physical model is declared.
  const guid = context.scalar(doc, "IFCGUID");
  const paths = context.families.referencedFamilies(doc);
  if (
    paths.length === 1 &&
    (/^F1(?:SYSTEM)?$/i.test(entityName ?? "") ||
      (guid &&
        /^F4(?:SYSTEM)?$/i.test(entityName ?? "") &&
        !context.scalar(doc, "OBJECTMODELPOINTER")))
  )
    (context.result.contextFamilies ??= []).push({
      occurrenceId: id,
      path: paths[0],
    });
  const node = {
    id,
    documentPath: path,
    parentId,
    viaField,
    relationKind: cbmRelationKind(viaField),
    ...(entityName ? { entityName } : {}),
  };
  context.result.cbmOccurrences.push(node);
  return node;
}

async function bindObjectModel(
  context: SourceGraphContext,
  node: CbmOccurrence,
  doc: SourceDocument,
  physicalScopes: PhysicalScope[],
  line: number | undefined,
  depth: number,
  omp: string,
): Promise<PhysicalScope[] | undefined> {
  const { result, resolve, families, physicalScopeIndex, check } = context;
  const { id, documentPath: path, entityName } = node;
  const target = resolve(path, "OBJECTMODELPOINTER", omp);
  if (!target) {
    result.diagnostics.push({ kind: "missing-object-model", source: id });
    return physicalScopes;
  }
  const declarationLocation = { path, line };
  // A CBM ancestor is context only. Match descendants by DEV identity, excluding the root.
  const nearest = physicalScopes[physicalScopes.length - 1];
  const candidates = nearest
    ? physicalScopeIndex.matchingDescendants(nearest, target)
    : [];
  if (candidates.length && nearest) {
    result.aliases.push({
      sourceId: id,
      status: candidates.length === 1 ? "confirmed" : "ambiguous",
      candidates: candidates.map((row) => row.id),
    });
    if (candidates.length === 1) {
      const row = candidates[0];
      families.assignFamilies(doc, row);
      row.sources = [...row.sources, path];
      row.properties = [...row.properties, ...objectFields(doc)];
      updateSourceNames(row);
    }

    return [
      ...physicalScopes,
      physicalScopeIndex.child(nearest, target, candidates),
    ];
  }
  if (entityName?.toUpperCase() === "PARTINDEX") {
    result.aliases.push({ sourceId: id, status: "unresolved", candidates: [] });
    const attributeId = `attribute:${id}:${target}`;
    if (!check(depth, attributeId, target)) return;
    await addAttributeOnlyRecord(
      context,
      doc,
      target,
      id,
      attributeId,
      declarationLocation,
    );
    return physicalScopes;
  }
  const firstRecord = result.records.length;
  await expandDevOccurrences(
    context,
    target,
    `dev:${id}:${target}`,
    "",
    node,
    new Set(),
    0,
    declarationLocation,
  );
  return [
    ...physicalScopes,
    physicalScopeIndex.root(result.records.slice(firstRecord)),
  ];
}

async function addAttributeOnlyRecord(
  context: SourceGraphContext,
  doc: SourceDocument,
  target: string,
  id: string,
  attributeId: string,
  declarationLocation: NonNullable<SourceRecord["declarationLocation"]>,
) {
  const { result, options, document, scalar, families } = context;
  const path = declarationLocation.path;
  let targetDoc: SourceDocument;
  try {
    targetDoc = await document(target);
  } catch (error) {
    if (options.signal?.aborted || (error as Error)?.name === "AbortError")
      throw error;
    result.diagnostics.push({ kind: "read-failed", source: target });
    targetDoc = {
      path: target,
      rawLines: [],
      fields: [],
    };
  }
  const row: SourceRecord = {
    id: attributeId,
    track: "dev",
    source: target,
    source_type: scalar(targetDoc, "TYPE") || scalar(targetDoc, "DEVICETYPE"),
    name: "",
    parent: "",
    properties: [...objectFields(targetDoc), ...objectFields(doc)],
    sources: [path, target],
    context: [id],
    guid: "",
    attributeOnly: true,
    declarationLocation,
    attributeContextId: id,
    relations: [],
  };
  updateSourceNames(row);
  (result.attributeRecords ??= []).push(row);
  families.assignFamilies(doc, row);
  families.assignFamilies(targetDoc, row);
}
