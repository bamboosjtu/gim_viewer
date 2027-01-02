import { randomUUID } from "node:crypto";
import { open, rename, rm, stat, mkdir } from "node:fs/promises";
import { dirname, basename, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

function csvCell(v) {
  const s = v == null ? "" : String(v);
  return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
}
export const columns = [
  "entityId",
  "displayName",
  "displayTypeName",
  "level",
  "parentEntityKey",
  "parentName",
  "verdict",
  "missingAttributes",
  "issues",
  "sourceIds",
  "locations",
  "attributeSources",
];
export function* csvLines(report) {
  yield columns.join(",") + "\r\n";
  const scopes = new Map(report.scopeCoverage.map((s) => [s.scopeId, s]));
  const locations = new Map(report.locations.map((l) => [l.locationId, l]));
  for (const entity of report.failedEntities) {
    const locationIds = new Set(entity.identity.locationIds);
    const scopeIds = new Set();
    for (const issue of entity.issues) {
      for (const e of issue.evidence) locationIds.add(e.locationId);
      for (const id of issue.scopeIds) scopeIds.add(id);
    }
    const row = {
      ...entity.identity,
      ...entity.relationships,
      entityId: entity.identity.id,
      verdict: entity.verdict,
      missingAttributes: entity.missingAttributes.join("、"),
      issues: entity.issues,
      locations: [...locationIds].map((id) => locations.get(id)),
      attributeSources: [...scopeIds].map((id) => scopes.get(id)),
    };
    yield (
      columns
        .map((k) =>
          csvCell(
            typeof row[k] === "object" && row[k] !== null
              ? JSON.stringify(row[k])
              : row[k],
          ),
        )
        .join(",") + "\r\n"
    );
  }
}
export function* jsonChunks(r) {
  yield "{";
  let first = true;
  for (const [key, value] of Object.entries(r)) {
    if (value === undefined) continue;
    yield (first ? "" : ",") + JSON.stringify(key) + ":";
    first = false;
    if (!Array.isArray(value)) {
      yield JSON.stringify(value);
      continue;
    }
    yield "[";
    for (const [i, item] of value.entries())
      yield (i ? "," : "") + JSON.stringify(item);
    yield "]";
  }
  yield "}\n";
}
function* batches(chunks) {
  let buffer = "";
  for (const chunk of chunks) {
    buffer += chunk;
    if (buffer.length >= 65536) {
      yield buffer;
      buffer = "";
    }
  }
  if (buffer) yield buffer;
}
async function protectInput(input, out) {
  const a = await stat(input, { bigint: true });
  let b;
  try {
    b = await stat(out, { bigint: true });
  } catch (err) {
    if (err.code === "ENOENT") return;
    throw err;
  }
  if (a.dev === b.dev && a.ino === b.ino)
    throw new Error("输出路径与输入文件相同");
}
export async function publishReport(
  report,
  { format, out, protectedPaths = [], signal },
) {
  const chunks = batches(
    format === "csv" ? csvLines(report) : jsonChunks(report),
  );
  if (!out) {
    await pipeline(Readable.from(chunks), process.stdout, {
      end: false,
      signal,
    });
    return;
  }
  const path = resolve(out),
    folder = dirname(path);
  for (const input of protectedPaths) await protectInput(input, path);
  await mkdir(folder, { recursive: true });
  const tmp = join(folder, "." + basename(path) + "." + randomUUID() + ".tmp");
  const handle = await open(tmp, "wx", 0o600);
  try {
    const stream = handle.createWriteStream({ autoClose: true });
    await pipeline(Readable.from(chunks), stream, { signal });
    signal?.throwIfAborted();
    await rename(tmp, path);
  } finally {
    await handle.close();
    await rm(tmp, { force: true });
  }
}
