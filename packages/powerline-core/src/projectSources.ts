import { buildLineGimGraphFromTexts } from "./lineCbmParserCore.js";
import {
  LineParserTextCache,
  type LineParserTextFile,
} from "./lineParserCache.js";
import { cbmBindings, familyField } from "./lineSourceBindings.js";
import { parseLineFam } from "./lineFamParser.js";
import { parseKeyValue } from "@gim/gim-primitives/kvParser.js";
import type { GimGraphNode } from "./gimGraphTypes.js";
import type { Attribute, Finding } from "./domain.js";
export type ProjectionProgress = (
  stage: string,
  done: number,
  total: number,
) => void;
export type ProjectSources = ReturnType<typeof readProjectSources>;

export const pathKey = (s: string) =>
  s.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
export const entity = (n: GimGraphNode) => n.entityName.toUpperCase();
export const unique = <T>(values: T[]) => [...new Set(values)];
function followAttributeSources(
  n: GimGraphNode,
  cache: LineParserTextCache,
  follow: (ref: string, depth: number, ownAttributes: boolean) => void,
) {
  const owned = cbmBindings(
    n,
    (ref, owner) => cache.resolveOriginalPath(ref, owner),
    () => {},
  );
  const attributesFrom = new Set(
    [...owned.families, ...owned.models].map((e) => e.path),
  );
  for (const ref of [
    ...n.refs.famFiles,
    ...n.refs.devFiles,
    ...n.refs.phmFiles,
    ...n.refs.modFiles,
  ])
    follow(ref, 0, attributesFrom.has(ref));
}

/** Source traversal is local to one project and memoized per declaring node. */
function createEvidenceReader(
  cache: LineParserTextCache,
  resolveFile: (ref: string, owner?: string) => string | undefined,
) {
  const attrMemo = new Map<
    string,
    { attrs: Attribute[]; refs: string[]; mods: string[] }
  >();
  function evidence(n: GimGraphNode) {
    const old = attrMemo.get(n.path);
    if (old) return old;
    const refs = new Set<string>([n.path]);
    const mods: string[] = [];
    const attrs: Attribute[] = Object.entries(n.rawProps).map(
      ([key, value]) => ({ label: key, key, value, source: n.path }),
    );
    const visited = new Map<string, boolean>();
    const follow = (
      ref: string,
      depth = 0,
      ownAttributes = true,
      sourcePath?: string,
    ) => {
      if (depth > 32) return;
      const actual = resolveFile(ref, sourcePath);
      if (!actual) return;
      const seen = visited.get(pathKey(actual));
      if (seen === true || (seen === false && !ownAttributes)) return;
      visited.set(pathKey(actual), ownAttributes);
      refs.add(actual);
      if (/\.mod$/i.test(actual)) {
        mods.push(actual);
        return;
      }
      const text = cache.getText(actual);
      if (text == null) return;
      if (/\.fam$/i.test(actual)) {
        if (ownAttributes)
          for (const a of parseLineFam(text))
            attrs.push({
              label: a.display_key || a.prop_key,
              key: a.prop_key,
              value: a.prop_value ?? "",
              raw: a.raw_line ?? "",
              source: actual,
            });
        return;
      }
      if (!/\.(dev|phm)$/i.test(actual)) return;
      const props = parseKeyValue(text);
      for (const [key, value] of Object.entries(props)) {
        // A bolt/insulator inside an assembly supplies source evidence, not tower properties.
        // Keep every referenced file, but project attributes only from the object's own DEV/FAM.
        if (ownAttributes && /\.dev$/i.test(actual))
          attrs.push({ label: key, key, value, source: actual });
        if (
          (familyField.test(key) ||
            /^(SOLIDMODEL\d+|SUBDEVICE\d+)$/.test(key)) &&
          /\.(fam|dev|phm|mod)$/i.test(value)
        )
          follow(
            value,
            depth + 1,
            ownAttributes && /\.dev$/i.test(actual) && familyField.test(key),
            actual,
          );
      }
    };
    followAttributeSources(n, cache, follow);
    const result = { attrs, refs: [...refs], mods: unique(mods) };
    attrMemo.set(n.path, result);
    return result;
  }
  return evidence;
}

export function readProjectSources(
  files: LineParserTextFile[],
  progress?: ProjectionProgress,
) {
  const cache = new LineParserTextCache(files);
  progress?.("解析工程结构", 0, files.length);
  const graph = buildLineGimGraphFromTexts(files, cache);
  if (!graph.root) throw new Error("工程没有可达的 project.cbm 入口");
  const nodes = [...graph.nodesByPath.values()];
  const resolveNode = (ref: string, owner?: string) => {
    const path = cache.resolveOriginalPath(ref, owner);
    return path ? graph.nodesByPath.get(path) : undefined;
  };
  const findings: Finding[] = [];
  const missing = new Set<string>();
  const resolveFile = (
    ref: string,
    sourcePath?: string,
  ): string | undefined => {
    const path = cache.resolveOriginalPath(ref, sourcePath);
    if (!path && !missing.has(ref)) {
      missing.add(ref);
      findings.push({
        severity: "WARNING",
        code: "missing-reference",
        message: "引用文件缺失或存在歧义",
        source: ref,
      });
    }
    return path ?? undefined;
  };
  for (const node of nodes) {
    for (const ref of node.refs.unresolvedFiles ?? []) {
      if (/\.cbm$/i.test(ref)) {
        findings.push({
          severity: "WARNING",
          code: "missing-cbm-reference",
          message: "结构引用目标缺失或存在歧义",
          source: node.path,
        });
      } else if (/\.(fam|dev|phm|mod)$/i.test(ref) && !missing.has(ref)) {
        missing.add(ref);
        findings.push({
          severity: "WARNING",
          code: "missing-reference",
          message: "引用文件缺失或存在歧义",
          source: ref,
        });
      }
    }
  }
  const evidence = createEvidenceReader(cache, resolveFile);
  return { root: graph.root, nodes, cache, resolveNode, evidence, findings };
}

export const pick = (attrs: Attribute[], keys: string[]) => {
  for (const key of keys) {
    const a = attrs.find(
      (v) =>
        (v.key.toUpperCase() === key.toUpperCase() || v.label === key) &&
        v.value.trim(),
    );
    if (a) return a.value;
  }
  return undefined;
};
