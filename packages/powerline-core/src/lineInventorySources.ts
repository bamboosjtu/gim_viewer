import physicalTypes from "@gim/gim-primitives/line-template-types.json";
import {
  declaredFileEdges,
  familyField,
  type Gap,
  type FileEdge,
  type ResolveLineFile,
} from "./lineSourceBindings.js";
import type { LineDevProperty } from "./lineDevParser.js";
import type { LineFamProperty } from "./lineFamParser.js";

type MaybePromise<T> = T | Promise<T>;
export interface LineInventoryReader {
  resolve: ResolveLineFile;
  modelFields(path: string): MaybePromise<readonly LineDevProperty[] | null>;
  modCode?(path: string): MaybePromise<string | undefined>;
  familyFields(path: string): MaybePromise<readonly LineFamProperty[] | null>;
}
export const conductorTypes = new Set([
  "CONDUCTOR",
  "GROUNDWIRE",
  "OPGW",
  "ADSS",
]);
const deviceTypes = new Set([
  ...physicalTypes,
  ...conductorTypes,
  "TOWER",
  "STRING",
  "SPACER",
  "DAMPER",
  "CROSS",
]);
export const standardType = (code: string) =>
  deviceTypes.has(code) ? "line:" + code : null;
export interface ModelFacts {
  path: string;
  type: string;
  modPaths?: string[];
  families: FileEdge[];
  children: FileEdge[];
  blockedFamilies: boolean;
}
const physicalField =
  /^(?:SOLIDMODEL|SOLIDS|SUBDEVICE|OBJECTMODELPOINTER)\d*$/i;
function checkAssemblyCounts(
  path: string,
  fields: Map<string, string[]>,
  gap: Gap,
) {
  for (const [countField, pattern] of [
    ["SOLIDMODELS.NUM", /^SOLIDMODEL(\d+)$/],
    ["SUBDEVICES.NUM", /^SUBDEVICE(\d+)$/],
  ] as const) {
    const declaration = fields.get(countField);
    if (!declaration) continue;
    const values = new Set(declaration),
      count = Number(declaration[0]);
    const indices = new Set<number>();
    for (const [field, targets] of fields) {
      const match = pattern.exec(field);
      if (match && targets.some((v) => v.trim())) indices.add(Number(match[1]));
    }
    if (
      values.size !== 1 ||
      count !== indices.size ||
      [...indices].some((i) => i >= count)
    )
      gap(path, countField, "数量与物理装配槽位不一致");
  }
}
function modelFacts(
  path: string,
  rows: readonly LineDevProperty[] | null,
  resolve: LineInventoryReader["resolve"],
  gap: Gap,
): ModelFacts {
  const fields = new Map<string, string[]>();
  for (const { prop_key, prop_value } of rows ?? []) {
    const field = prop_key.trim().toUpperCase();
    if (
      field !== "SOLIDMODELS.NUM" &&
      field !== "SUBDEVICES.NUM" &&
      field !== "DEVICETYPE" &&
      !familyField.test(field) &&
      !physicalField.test(field)
    )
      continue;
    const values = fields.get(field) ?? [];
    values.push(prop_value?.trim() ?? "");
    fields.set(field, values);
  }
  checkAssemblyCounts(path, fields, gap);
  const declared = new Set(
    (fields.get("DEVICETYPE") ?? []).map((v) => v.toUpperCase()),
  );
  const type = declared.size > 1 ? "?" : ([...declared][0] ?? "");
  if (!rows?.length) gap(path, "装配", "物理声明为空或未能读取");
  if (declared.size > 1) gap(path, "DEVICETYPE", "物理类型声明冲突");
  let blockedFamilies = rows === null;
  const families = declaredFileEdges(
    fields,
    familyField,
    /\.fam$/i,
    path,
    resolve,
    () => {
      blockedFamilies = true;
    },
  );
  const children = declaredFileEdges(
    fields,
    physicalField,
    /\.(dev|phm)$/i,
    path,
    resolve,
    gap,
  );
  const modPaths: string[] = [];
  for (const [key, targets] of fields) {
    if (!physicalField.test(key) || !targets.some((x) => /\.mod$/i.test(x)))
      continue;
    const target = targets.length === 1 ? resolve(targets[0], path) : null;
    if (target) modPaths.push(target);
    else modPaths.push("");
  }
  return {
    path,
    type,
    families,
    children,
    blockedFamilies,
    ...(modPaths.length ? { modPaths } : {}),
  };
}

/** File facts are read once even for cyclic or multiply placed compound templates. */
export async function physicalModels(
  roots: Iterable<string>,
  reader: LineInventoryReader,
  gap: Gap,
  signal?: AbortSignal,
) {
  const paths = new Set(roots),
    models = new Map<string, ModelFacts>();
  for (const path of paths) {
    signal?.throwIfAborted();
    let rows = null;
    try {
      rows = await reader.modelFields(path);
    } catch {
      signal?.throwIfAborted();
    }
    const facts = modelFacts(path, rows, reader.resolve, gap);
    models.set(path, facts);
    for (const child of facts.children) paths.add(child.path);
  }
  return models;
}
