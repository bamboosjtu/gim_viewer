import type { EngineeringEntity } from "../semantic/types.js";
import type { SourceRecord } from "../shared/sourceRecord.js";
import type { CbmOccurrence } from "../source/sourceGraph.js";

function instanceCode(record: SourceRecord) {
  for (const p of record.properties) {
    if (
      !p.keys?.some((k) =>
        /^(?:屏柜编号|位号|装置编号|三维设计模型编码|设备编码|电网工程标识系统编码|GRIDIDENTIFICATIONSYSTEMCODE)$/i.test(
          k,
        ),
      )
    )
      continue;
    const v = p.value.trim();
    if (v && !/^(?:0|--?|\/|无|NULL\d*|软件自动生成|&.*)$/i.test(v)) return v;
  }
  return "";
}

function placement(
  record: SourceRecord,
  nodes: ReadonlyMap<string, CbmOccurrence>,
) {
  const origin = record.devOccurrence;
  if (!origin) return "";
  const parts: string[] = [];
  let current = nodes.get(origin.cbmOccurrenceId);
  const seen = new Set<string>();
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    const slot = /^SUB(?:SYSTEM|DEVICE)(\d+)$/i.exec(current.viaField);
    if (slot) parts.push(slot[1]);
    current = current.parentId ? nodes.get(current.parentId) : undefined;
  }
  const address = origin.assemblyPath.replace(/sub:/g, "");
  const path = [...parts.reverse(), address].filter(Boolean).join("/");
  return path ? "来源 " + path : "";
}

/** Only duplicated entity titles need a placement caption. An address
 * is a UI hint, never a design code, class, identity or assignment key. */
export function instanceTitles(
  index: ReadonlyMap<string, SourceRecord>,
  cbms: readonly CbmOccurrence[],
) {
  const groups = new Map<string, EngineeringEntity[]>();
  let nodes: Map<string, CbmOccurrence> | undefined;
  function add(e: EngineeringEntity) {
    const category = e.browseClass?.category ?? e.category;
    const key = category + ":" + (e.browseName || e.name);
    const group = groups.get(key);
    if (group) group.push(e);
    else groups.set(key, [e]);
  }
  function describe(group: EngineeringEntity[]) {
    const codes = new Map<string, number>();
    const items = group.map((entity) => {
      const ids = new Set(entity.sourceIds);
      const root = entity.sourceIds.find(
        (id) => !ids.has(index.get(id)?.parent ?? ""),
      );
      const record = root && index.get(root);
      const code = record ? instanceCode(record) : "";
      codes.set(code, (codes.get(code) ?? 0) + 1);
      return { entity, record, code };
    });
    for (const { entity, record, code } of items) {
      if (!record) continue;
      const suffix =
        code && codes.get(code) === 1
          ? code
          : record.ifcOccurrence
            ? "IFC #" + record.ifcOccurrence.expressId
            : placement(
                record,
                (nodes ??= new Map(cbms.map((node) => [node.id, node]))),
              );
      if (suffix) entity.placementLabel = suffix;
    }
  }
  return {
    add,
    finish: () => {
      for (const group of groups.values())
        if (group.length > 1) describe(group);
    },
  };
}

/** Read only the cable's own fields. Group labels never establish a connection. */
export function circuitLabel(
  entity: EngineeringEntity,
  index: ReadonlyMap<string, SourceRecord>,
) {
  if (
    entity.standardClass?.id !== "material:cable" ||
    entity.sourceIds.length !== 1
  )
    return;
  const record = index.get(entity.sourceIds[0]);
  if (!record) return;
  const fields = new Map<string, string | null>();
  for (const property of record.properties) {
    for (const key of property.keys ?? []) {
      const type = circuitFields.get(key);
      if (!type) continue;
      const value = property.value.trim();
      if (!value || /^(?:--?|\/|无|其他|NULL\d*|软件自动生成)$/i.test(value))
        continue;
      fields.set(
        type,
        fields.has(type) && fields.get(type) !== value ? null : value,
      );
    }
  }
  const medium = fields.get("medium");
  if (!medium) return;
  entity.circuit = {
    medium,
    origin: fields.get("origin") ?? undefined,
    code: fields.get("code") ?? undefined,
  };
}
const circuitFields = new Map([
  ["用途划分", "medium"],
  ["传输介质", "medium"],
  ["起点位置", "origin"],
  ["起端名称", "origin"],
  ["原回路号", "code"],
  ["回路号", "code"],
]);
