import { createEntryIndex, getCaseInsensitiveKv } from "@gim/gim-sdk/source";
import {
  keyValueDiagnostics,
  parseKeyValue,
} from "@gim/gim-primitives/kvParser.js";
import type { SourceEntry } from "../native/projectSource";

export type ProjectKind =
  "transmission_line" | "substation" | "equipment" | "hybrid" | "unknown";
export interface ProjectClassification {
  kind: ProjectKind;
  rootEntry?: string;
  diagnostic?: string;
}
type ReadText = (entry: SourceEntry) => Promise<string | undefined>;
type Resolve = (ref: string, owner?: string) => string | null;

// Match against exact keys. Names such as WIREWEIGHT and CROSSSECTION occur outside line projects.
const lineKeys = new Set([
  "SECTIONS.NUM",
  "STRAINSECTIONS.NUM",
  "GROUPS.NUM",
  "TOWERS.NUM",
  "STRINGS.NUM",
  "BASES.NUM",
  "GROUPTYPE",
  "WIRETYPE",
  "KVALUE",
  "POINT0.BLHA",
  "DEVICETYPE",
]);

function entrySignals(fields: Record<string, string>) {
  return {
    line:
      Object.keys(fields).some((key) => lineKeys.has(key.toUpperCase())) ||
      /^(Tower_Device|Wire_Device|WIRE|CROSS)$/i.test(
        String(getCaseInsensitiveKv(fields, "ENTITYNAME") ?? ""),
      ),
    station: Object.keys(fields).some((key) =>
      /^(IFC\.NUM|IFCFILE|IFCGUID|IFC\d+)$/i.test(key),
    ),
  };
}

/** Certify an unwrapped device from its real DEV graph, retaining repeated child edges. */
async function findDevRoot(
  entries: SourceEntry[],
  resolve: Resolve,
  read: ReadText,
) {
  const parents = new Map(entries.map((entry) => [entry.path, 0]));
  const children = new Map<string, string[]>();
  let hasGeometry = false;
  for (const entry of entries) {
    const text = await read(entry);
    if (text === undefined) return;
    const fields = parseKeyValue(text, entry.path);
    if (
      keyValueDiagnostics(fields).some((d) =>
        /^(SUBDEVICE|SOLIDMODEL)/i.test(d.field),
      )
    )
      return;
    const refs: string[] = [];
    for (const [key, value] of Object.entries(fields)) {
      if (/^SUBDEVICE\d+$/i.test(key) && value) {
        const child = resolve(value, entry.path);
        if (!child || !parents.has(child)) return;
        parents.set(child, parents.get(child)! + 1);
        refs.push(child);
      } else if (
        /^SOLIDMODEL\d+$/i.test(key) &&
        /\.(phm|mod|stl)$/i.test(value) &&
        resolve(value, entry.path)
      ) {
        hasGeometry = true;
      }
    }
    children.set(entry.path, refs);
  }
  const order = [...parents.keys()].filter((path) => parents.get(path) === 0);
  if (order.length !== 1 || !hasGeometry) return;
  for (let i = 0; i < order.length; i++) {
    for (const child of children.get(order[i])!) {
      const remaining = parents.get(child)! - 1;
      parents.set(child, remaining);
      if (remaining === 0) order.push(child);
    }
  }
  if (order.length === entries.length) return order[0];
}

export async function classifyProject(
  magic: string | undefined,
  entries: SourceEntry[],
  read: ReadText,
): Promise<ProjectClassification> {
  const byPath = new Map(entries.map((entry) => [entry.path, entry]));
  const index = createEntryIndex(byPath.keys());
  const rootEntry = index.resolve("project.cbm") ?? undefined;
  if (magic === "GIMPKGT") return { kind: "transmission_line", rootEntry };
  const cbms = entries.filter((entry) => /\.cbm$/i.test(entry.path));
  const hasIfc = entries.some((entry) => /\.ifc$/i.test(entry.path));
  let onlyCbm: Record<string, string> | undefined;
  if (!hasIfc && cbms.length === 1) {
    const entry = cbms[0];
    onlyCbm = parseKeyValue((await read(entry)) ?? "", entry.path);
    if (
      /^device$/i.test(
        String(getCaseInsensitiveKv(onlyCbm, "ENTITYNAME") ?? ""),
      )
    ) {
      const dev = index.resolve(
        String(getCaseInsensitiveKv(onlyCbm, "OBJECTMODELPOINTER") ?? ""),
        entry.path,
      );
      return dev && /\.dev$/i.test(dev)
        ? { kind: "equipment", rootEntry: entry.path }
        : { kind: "unknown", diagnostic: "Device CBM 的 DEV 引用缺失或不唯一" };
    }
  }
  if (!hasIfc && !cbms.length) {
    const devs = entries.filter((entry) => /\.dev$/i.test(entry.path));
    if (devs.length) {
      const root = await findDevRoot(devs, index.resolve, read);
      return root
        ? { kind: "equipment", rootEntry: root }
        : {
            kind: "unknown",
            diagnostic: "未确认覆盖全部 DEV 且无环的唯一装配根",
          };
    }
  }
  if (magic === "GIMPKGS") return { kind: "substation", rootEntry };
  const readFields = async (entry: SourceEntry) =>
    onlyCbm && cbms[0] === entry
      ? onlyCbm
      : parseKeyValue((await read(entry)) ?? "", entry.path);
  return classifyBare(
    entries,
    rootEntry ? byPath.get(rootEntry) : undefined,
    hasIfc,
    !!index.resolve("FileDevRelation.cbm"),
    readFields,
  );
}

async function classifyBare(
  entries: SourceEntry[],
  root: SourceEntry | undefined,
  hasIfc: boolean,
  hasRelation: boolean,
  readFields: (entry: SourceEntry) => Promise<Record<string, string>>,
): Promise<ProjectClassification> {
  const rootEntry = root?.path;
  const hasLineLayout = ["Cbm", "Dev", "Mod"].every((dir) =>
    entries.some((entry) =>
      entry.path.split(/[\\/]/).slice(0, -1).includes(dir),
    ),
  );
  if (hasLineLayout && !hasIfc) return { kind: "transmission_line", rootEntry };
  if (
    hasIfc &&
    !entries.some((entry) =>
      /(?:^|[\\/])(?:Cbm|Dev|Mod|Phm|Fam)[\\/]/.test(entry.path),
    )
  )
    return { kind: "substation", rootEntry };
  const seed = root
    ? entrySignals(await readFields(root))
    : { line: false, station: false };
  let station = hasIfc || seed.station;
  let line = seed.line;
  let inspected = root ? 1 : 0;
  for (const entry of entries) {
    if (entry.path === rootEntry || !/\.(cbm|dev|fam)$/i.test(entry.path))
      continue;
    if (inspected++ >= 128 || (station && line)) break;
    const signals = entrySignals(await readFields(entry));
    line ||= signals.line;
    station ||= signals.station;
  }
  if (station && line)
    return { kind: "hybrid", rootEntry, diagnostic: "同时发现变电与线路来源" };
  if (line) return { kind: "transmission_line", rootEntry };
  if (station || (rootEntry && hasRelation))
    return { kind: "substation", rootEntry };
  return {
    kind: "unknown",
    rootEntry,
    diagnostic: "来源证据不足，可继续查阅条目",
  };
}
