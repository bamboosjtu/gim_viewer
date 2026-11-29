const roles = new Map([
  ["工程属性", "engineering"],
  ["工程信息", "engineering"],
  ["engineering", "engineering"],
  ["engineeringproperties", "engineering"],
  ["技术属性", "technical"],
  ["部件技术属性", "technical"],
  ["设计参数", "technical"],
  ["technical", "technical"],
  ["pset_manufacturertypeinformation", "technical"],
  ["pset_manufactureroccurrence", "technical"],
]);

function propertyRole(group) {
  if (group.kind === "quantity") return "quantity";
  return roles.get(group.name.trim().toLowerCase()) ?? "unknown";
}

export function emitIfcProperties(
  builder,
  object,
  owner,
  schema,
  sourceId,
  address,
) {
  const selector = {
    capability: "ifc-properties",
    schema,
    modelId: object.modelId,
    expressId: object.expressId,
  };
  const locationId = builder.locate(sourceId, object.sourcePath, address);
  if (object.propertyDataDeferred || !object.propertySets.length) {
    for (const applicability of ["instance", "type"]) {
      const scope = builder.scope(
        sourceId,
        object.sourcePath,
        "ifc-properties",
        "complete",
        object.propertyDataDeferred ? "partial" : "ok",
        owner,
        {
          ...selector,
          applicability,
          propertyRole: "unknown",
          propertySetsEmpty: !object.propertyDataDeferred,
        },
      );
      if (object.propertyDataDeferred)
        builder.diagnostic(
          "ifc-properties-incomplete",
          "无法枚举对象的全部属性集",
          scope,
          [locationId],
        );
    }
  }
  for (const group of object.propertySets) {
    const classification = {
      propertySetName: group.name,
      propertyRole: propertyRole(group),
      applicability: group.applicability,
    };
    const scope = builder.scope(
      sourceId,
      object.sourcePath,
      group.name,
      "complete",
      group.truncated || object.propertyDataDeferred ? "partial" : "ok",
      owner,
      { ...selector, propertySetId: group.id, ...classification },
    );
    if (group.truncated)
      builder.diagnostic(
        "ifc-properties-incomplete",
        "属性集存在未解析的关系或值",
        scope,
        [locationId],
      );
    for (const value of group.values) {
      const locationId = builder.locate(sourceId, object.sourcePath, {
        ...address,
        propertySetId: group.id,
        propertyId: value.id,
        applicability: classification.applicability,
        field: value.name,
      });
      builder.project.attributes.push({
        entityId: owner,
        scopeId: scope.scopeId,
        locationId,
        keys: [value.name],
        raw: value.raw,
        normalizedValue: value.value,
        rawType: value.dataType,
        unit: value.unit,
        section: group.name,
        ...classification,
      });
    }
  }
}
