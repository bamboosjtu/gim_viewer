import { XMLParser, XMLValidator } from "fast-xml-parser";
import { parseDev, parsePhm, parseXmlModRoot } from "@gim/gim-sdk/parser";
import { sourceReferenceCandidates } from "@gim/gim-sdk/source";

const xml = new XMLParser({
  preserveOrder: true,
  attributeNamePrefix: "",
  ignoreAttributes: false,
  parseAttributeValue: false,
  parseTagValue: false,
  ignoreDeclaration: true,
  processEntities: false,
});

function nodes(rows, depth = 0) {
  if (depth > 512) throw Error("XML 层级超过解析上限");
  const children = [];
  for (const row of rows) {
    const tagName = Object.keys(row).find((k) => !/^(:@|#|\?)/.test(k));
    if (tagName)
      children.push({
        tagName,
        attrs: row[":@"] ?? {},
        children: nodes(row[tagName], depth + 1),
      });
  }
  return children;
}

// An origin span is an observation in this MOD's own frame, not a project
// size limit. Never infer a missing attribute or discard an entity from it.
function checkOrigins(b, path, entities) {
  const axes = [12, 13, 14].map((i) => ({ i, lo: Infinity, hi: -Infinity }));
  for (const e of entities) {
    if (!e.visible || e.id == null) continue;
    for (const axis of axes) {
      const mm = e.transformMatrix[axis.i];
      if (mm < axis.lo) {
        axis.lo = mm;
        axis.first = e.id;
      }
      if (mm > axis.hi) {
        axis.hi = mm;
        axis.last = e.id;
      }
    }
  }
  const span = (a) => a.hi - a.lo;
  const axis = axes.sort((a, b) => span(b) - span(a))[0];
  if (!(span(axis) > 0)) return;
  const step = 2 ** (Math.floor(Math.log2(span(axis) / 2000)) - 23) * 1000;
  if (step <= 1) return;
  b.diagnostic(
    "mod-coordinate-precision",
    "可见实体原点沿 " +
      "XYZ"[axis.i - 12] +
      " 轴相距 " +
      span(axis) +
      " mm，居中后单精度坐标间隔仍达 " +
      step +
      " mm。请核对矩阵和单位，属于显示精度风险。",
    undefined,
    [axis.first, axis.last].map((recordId) =>
      b.locate(path, path, {
        kind: "record",
        recordId,
        field: "TransformMatrix",
      }),
    ),
  );
}

function inspectMod(text, path, b) {
  if (/<!DOCTYPE\b/i.test(text) || XMLValidator.validate(text) !== true)
    throw Error("无法安全解析 XML");
  const roots = nodes(xml.parse(text));
  if (roots.length !== 1) throw Error("缺少唯一 XML 根节点");
  const doc = parseXmlModRoot(roots[0], {
    sourcePath: path,
    matrixLayout: "auto",
  });
  for (const issue of doc.diagnostics) {
    if (issue.code !== "invalid-source-matrix" && issue.code !== "invalid-xml")
      continue;
    b.diagnostic(issue.code, issue.message, undefined, [
      b.locate(path, path, {
        kind: "record",
        recordId: issue.entityId,
        field: issue.field,
      }),
    ]);
  }
  checkOrigins(b, path, doc.entities);
}

function inspectLinks(reader, b, path, model, pending) {
  function follow(field, value) {
    const hits = sourceReferenceCandidates(reader.entryIndex, value, path);
    if (hits.length === 1) {
      if (/\.(?:dev|phm|mod)$/i.test(hits[0])) pending.add(hits[0]);
      return;
    }
    const cause = hits.length ? "几何引用存在多个候选" : "归档中找不到几何引用";
    b.diagnostic(
      hits.length
        ? "geometry-ambiguous-dependency"
        : "geometry-missing-dependency",
      cause + "，" + field + "=" + value,
      undefined,
      [
        b.locate(path, path, { kind: "record", field }),
        ...hits.map((p) => b.locate(p, p, { kind: "file" })),
      ],
    );
  }
  for (const edge of model.solidModels)
    follow(edge.sourceSlot, edge.solidModelPath);
  for (const edge of model.subDevices ?? [])
    follow("SUBDEVICE" + edge.sourceIndex, edge.devPath);
}

/** Offline only. Check referenced definitions once, never expand placements
 * into meshes or impose an entity-specific modelling convention. */
export async function inspectGeometrySources(reader, b, records, signal) {
  const pending = new Set();
  for (const record of records)
    if (record.devOccurrence && /\.dev$/i.test(record.source))
      pending.add(record.source);
  for (const path of pending) {
    signal?.throwIfAborted();
    try {
      if (/\.mod$/i.test(path)) {
        const bytes = await reader.readBytes(path);
        let text;
        try {
          text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        } catch {
          text = new TextDecoder("gb18030", { fatal: true }).decode(bytes);
        }
        inspectMod(text, path, b);
      } else {
        const parse = /\.dev$/i.test(path) ? parseDev : parsePhm;
        inspectLinks(
          reader,
          b,
          path,
          parse(await reader.readText(path), path),
          pending,
        );
      }
    } catch (error) {
      signal?.throwIfAborted();
      b.diagnostic(
        "geometry-evidence-unavailable",
        "几何来源未能复核，" + error.message,
        undefined,
        [b.locate(path, path, { kind: "file" })],
      );
    }
  }
}
