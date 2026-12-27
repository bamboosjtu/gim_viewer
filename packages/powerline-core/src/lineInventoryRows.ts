import { PARSER_LIMITS } from "@gim/gim-primitives/parserLimits.js";
import { pathKey } from "./projectSources.js";
import type { FileEdge, InventoryGap } from "./lineSourceBindings.js";
import { standardType, type ModelFacts } from "./lineInventorySources.js";

export interface LineInventoryEntity {
  id: string;
  name: string;
  entityTypeId: string | null;
  recognitionStatus?:
    | "generic"
    | "missing-type"
    | "type-conflict"
    | "slot-mismatch"
    | "unresolved-reference"
    | "unknown-type";
  declaration?: {
    types: string[];
    slot: string;
    expected?: string;
    models: string[];
  };
  crossing?: import("./crossingClassification.js").CrossingClassification;
  level: "instance" | "component" | "template";
  sourceIds: string[];
  ownerId: string | null;
  parentId: string | null;
}
export class InventoryRows {
  readonly entities = new Map<string, LineInventoryEntity>();
  readonly families: {
    entityId: string;
    sourceId: string;
    path: string;
    section: string;
  }[] = [];
  readonly blockedEntityIds = new Set<string>();
  readonly pending = new Map<string, InventoryGap>();
  readonly relations: {
    kind: "instance-of" | "attached-to";
    from: string;
    to: string;
  }[] = [];
  private readonly assignments = new Set<string>();
  readonly gap = (path: string, field: string, reason: string) => {
    const id = JSON.stringify([path, field, reason]);
    this.pending.set(id, { id, sourceIds: [path], field, reason });
  };

  add(
    id: string,
    name: string,
    type: string | null,
    level: LineInventoryEntity["level"],
    path: string,
    ownerId: string | null = null,
    parentId: string | null = null,
  ) {
    const entity: LineInventoryEntity = {
      id,
      name,
      entityTypeId: type,
      level,
      sourceIds: [path],
      ownerId,
      parentId,
    };
    this.entities.set(id, entity);
    return entity;
  }
  bind(
    target: LineInventoryEntity,
    source: string,
    refs: FileEdge[],
    blocked: boolean,
    section: string,
  ) {
    if (blocked) {
      this.blockedEntityIds.add(target.id);
    }
    for (const { path } of refs) {
      const key = JSON.stringify([target.id, source, path, section]);
      if (this.assignments.has(key)) continue;
      this.assignments.add(key);
      this.families.push({
        entityId: target.id,
        sourceId: source,
        path,
        section,
      });
    }
  }
}

export const templateId = (path: string) => "template:" + pathKey(path);

/** Retain the template once, and its explicitly placed children per occurrence. PHM is a source container. */
export class LineTemplates {
  private readonly templates = new Map<string, LineInventoryEntity>();
  private readonly inferred = new Map<string, Set<string>>();
  private visitedPlacements = 0;
  constructor(
    private readonly models: Map<string, ModelFacts>,
    private readonly rows: InventoryRows,
  ) {
    for (const model of models.values()) {
      if (!/\.dev$/i.test(model.path)) continue;
      const entity = rows.add(
        templateId(model.path),
        model.path,
        standardType(model.type),
        "template",
        model.path,
      );
      if (model.type === "OTHERS") {
        entity.entityTypeId = "line:OTHERS";
        entity.recognitionStatus = "generic";
        entity.declaration = {
          types: [model.type],
          slot: "DEVICETYPE",
          models: [model.path],
        };
      }
      this.templates.set(model.path, entity);
      rows.bind(
        entity,
        model.path,
        model.families,
        model.blockedFamilies,
        "模板技术属性",
      );
    }
  }
  attach(
    entity: LineInventoryEntity,
    edges: FileEdge[],
    declaringPath: string,
  ) {
    for (const edge of edges) {
      const model = this.models.get(edge.path);
      if (!model) continue;
      const trail = new Set<string>();
      this.visit(
        model,
        entity,
        entity,
        [declaringPath, edge.field],
        trail,
        true,
      );
    }
  }
  private visit(
    model: ModelFacts,
    root: LineInventoryEntity,
    parent: LineInventoryEntity,
    slots: string[],
    trail: Set<string>,
    direct: boolean,
  ) {
    if (
      trail.has(model.path) ||
      trail.size >= PARSER_LIMITS.maxRecursionDepth
    ) {
      this.rows.gap(model.path, "装配", "物理装配存在循环或超过深度上限");
      return;
    }
    if (++this.visitedPlacements > PARSER_LIMITS.maxGeometryInstances) {
      this.rows.gap(root.sourceIds[0], "装配", "物理装配超过清册展开上限");
      return;
    }
    const template = this.templates.get(model.path);
    let placement = parent;
    if (template) {
      if (!direct) {
        const id = "part:" + JSON.stringify([root.id, ...slots, model.path]);
        placement = this.rows.add(
          id,
          model.type || model.path,
          template.entityTypeId,
          "component",
          model.path,
          root.id,
          parent.id,
        );
      }
      this.rows.relations.push({
        kind: "instance-of",
        from: placement.id,
        to: template.id,
      });
      if (placement.entityTypeId && model.type === "WIRE") {
        const types = this.inferred.get(model.path) ?? new Set<string>();
        types.add(placement.entityTypeId);
        this.inferred.set(model.path, types);
      }
    }
    trail.add(model.path);
    for (const edge of model.children) {
      const child = this.models.get(edge.path);
      if (this.visitedPlacements > PARSER_LIMITS.maxGeometryInstances) break;
      if (child)
        this.visit(
          child,
          root,
          placement,
          [...slots, edge.field],
          trail,
          false,
        );
    }
    trail.delete(model.path);
  }
  finish() {
    for (const [path, entity] of this.templates) {
      const types = this.inferred.get(path);
      if (types?.size === 1) entity.entityTypeId = [...types][0];
      if (!entity.entityTypeId) {
        const declared = this.models.get(path)!.type;
        entity.recognitionStatus =
          declared === "?"
            ? "type-conflict"
            : declared
              ? "unknown-type"
              : "missing-type";
        if (declared !== "?")
          this.rows.gap(
            path,
            "DEVICETYPE",
            declared ? "模板类型未收录" : "模板缺少类型声明",
          );
      }
    }
  }
}
