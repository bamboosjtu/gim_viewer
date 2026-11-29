import { sourceScalar } from "@gim/gim-sdk/source";

function objectIndex(model) {
  const guids = new Map();
  for (const object of model.objects) {
    if (!object.globalId) continue;
    const matches = guids.get(object.globalId) ?? [];
    matches.push(object);
    guids.set(object.globalId, matches);
  }
  return { guids, complete: model.objectEnumerationComplete === true };
}

export function resolveIfcReferences(graph, models) {
  const modelsByPath = new Map(
    models.map((model) => [model.entryPath, objectIndex(model)]),
  );
  const documents = new Map(graph.documents.map((doc) => [doc.path, doc]));
  const resolutions = new Map();
  for (const ref of graph.references) {
    if (
      ref.field.toUpperCase() !== "IFCFILE" ||
      ref.values ||
      !ref.candidates.length
    )
      continue;
    const doc = documents.get(ref.owner);
    const guid = doc && sourceScalar(doc, "IFCGUID");
    if (guid?.status !== "resolved") continue;
    const candidates = ref.candidates.flatMap((path) => {
      const model = modelsByPath.get(path);
      const hits =
        model?.guids.get(guid.value) ??
        model?.guids.get(guid.value.replace(/\$$/, "")) ??
        [];
      return hits.length
        ? hits.map((object) => ({ path, object }))
        : model?.complete
          ? []
          : [{ path }];
    });
    // An unread model remains a candidate even if another model has the GUID.
    const resolved =
      candidates.length === 1 &&
      candidates[0].object &&
      ref.candidates.every((path) => modelsByPath.get(path)?.complete);
    if (!resolved && candidates.length === 1 && ref.status === "ambiguous")
      continue;
    const status = resolved
      ? "resolved"
      : candidates.length >= 2
        ? "ambiguous"
        : candidates.length === 1
          ? "resolved"
          : "missing";
    // A unique file can remain a valid reference when its objects were not enumerated.
    // An object in a partially enumerated model does not establish a unique GUID.
    const reliable =
      status !== "resolved" || resolved
        ? candidates
        : candidates.map(({ path }) => ({ path }));
    resolutions.set(ref, { status, candidates: reliable });
  }
  return resolutions;
}
