import { entityKey } from "./identity.js";

const safeName = (name) =>
  typeof name === "string" &&
  name.trim() &&
  !/^(?:[\[{]|(?:dev|ifc|whole|cbm|line|attribute):|[\da-f-]{30,}$)/i.test(
    name,
  ) &&
  !/[\\/]|\.(?:dev|fam|cbm|ifc|mod)$/i.test(name)
    ? name
    : undefined;
export class EntityDescriptions {
  constructor(project, targets) {
    this.project = project;
    this.parents = new Map(
      project.relations
        .filter((x) => x.kind === "component-of")
        .map((x) => [x.from, x.to]),
    );
    this.targets = targets;
    this.bySource = new Map();
    for (const l of project.locations) {
      const rows = this.bySource.get(l.sourceId) ?? [];
      // Entity navigation uses object placements. Property/quantity rows remain
      // associated with their finding and do not become duplicate model addresses.
      const address = l.address;
      if (
        ["dev", "line", "ifc", "file"].includes(address.kind) &&
        address.propertyId === undefined &&
        address.propertySetId === undefined &&
        address.field === undefined
      )
        rows.push(l);

      if (rows.length) this.bySource.set(l.sourceId, rows);
    }
  }
  describe(e, issues, typeDirectory) {
    const displayTypeName =
      typeDirectory[e.entityTypeId]?.name ||
      e.displayTypeName ||
      (e.entityTypeId ? "工程实体" : "未识别类型");
    const parent = this.targets.get(this.parents.get(e.id));
    const locations = e.sourceIds.flatMap((id) => this.bySource.get(id) ?? []);
    return {
      entityKey: entityKey(e),
      verdict: "FAIL",
      identity: {
        id: e.id,
        displayName:
          e.name || (e.entityTypeId ? displayTypeName : "未命名实体"),
        displayTypeName,
        entityTypeId: e.entityTypeId ?? null,
        discipline: e.discipline,
        level: e.level,
        sourceIds: e.sourceIds,
        locationIds: [...new Set(locations.map((l) => l.locationId))],
        sourceName: e.name ?? null,
        modelGroupIds: this.project.modelHierarchy
          ? [
              ...new Set(
                e.sourceIds.flatMap((s) => [
                  ...(this.project.modelHierarchy.bySource.get(s) ?? []),
                ]),
              ),
            ]
          : undefined,
        candidates: e.identityCandidates ?? [],
      },
      relationships: {
        parentEntityKey: parent ? entityKey(parent) : null,
        parentName: safeName(parent?.name) ?? null,
        relatedInstances: [],
      },
      issues,
    };
  }
}
