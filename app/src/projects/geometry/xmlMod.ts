import { XMLParser, XMLValidator } from "fast-xml-parser";
import { parseXmlModRoot, type XmlModNode } from "@gim/gim-sdk/parser";

const reader = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: "",
  parseAttributeValue: false,
  parseTagValue: false,
  trimValues: false,
  ignoreDeclaration: true,
});

function readNodes(rows: Record<string, unknown>[]): XmlModNode[] {
  const nodes: XmlModNode[] = [];
  for (const row of rows) {
    const tagName = Object.keys(row).find(
      (key) => key !== ":@" && !key.startsWith("#") && !key.startsWith("?"),
    );
    if (tagName)
      nodes.push({
        tagName,
        attrs: (row[":@"] ?? {}) as Record<string, string>,
        children: readNodes(row[tagName] as Record<string, unknown>[]),
      });
  }
  return nodes;
}

export function readXmlMod(
  text: string,
  path: string,
  inheritedLayout?: import("@gim/gim-sdk/parser").MatrixLayout,
) {
  if (/<!DOCTYPE\b/i.test(text)) throw new Error("MOD 含不支持的 DOCTYPE");
  const valid = XMLValidator.validate(text);
  if (valid !== true) throw new Error(valid.err.msg);
  const roots = readNodes(reader.parse(text) as Record<string, unknown>[]);
  if (roots.length !== 1) throw new Error("MOD 缺少唯一 XML 根");
  return parseXmlModRoot(roots[0], {
    sourcePath: path,
    matrixLayout: "auto",
    inheritedLayout,
  });
}
