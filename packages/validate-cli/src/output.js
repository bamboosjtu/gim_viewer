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
  "displayName",
  "item",
  "entityId",
  "entityKey",
  "displayTypeName",
  "discipline",
  "level",
  "parentEntityKey",
  "parentName",
  "subject",
  "directEntityId",
  "ownerEntityId",
  "directSourceIds",
  "attributeSources",
  "evidenceState",
  "applicability",
  "conditionReason",
  "verdict",
  "issueId",
  "failureKind",
  "dimension",
  "ruleId",
  "message",
  "expected",
  "actual",
  "sourceRef",
  "evidence",
  "sourceIds",
  "locations",
  "references",
];
export function* csvLines(r) {
  yield columns.join(",") + "\r\n";
  const conditions = new Map(
    (r.applicability?.rows ?? [])
      .filter((x) => x.issueId)
      .map((x) => [x.issueId, x]),
  );
  const scopes = new Map((r.scopeCoverage ?? []).map((x) => [x.scopeId, x]));
  const locations = new Map(r.locations.map((l) => [l.locationId, l])),
    refs = new Map(r.references.map((x) => [x.referenceId, x]));
  for (const e of r.failedEntities)
    for (const issue of e.issues) {
      const row = {
        ...e,
        ...e.identity,
        parentEntityKey: e.relationships.parentEntityKey,
        parentName: e.relationships.parentName,
        ...issue,
        entityId: e.identity.id,
        ownerEntityId: e.identity.id,
        directEntityId: issue.subject?.id ?? e.identity.id,
        applicability: conditions.get(issue.issueId)?.state,
        conditionReason: conditions.get(issue.issueId)?.reason,
        directSourceIds: issue.subject?.sourceIds ?? e.identity.sourceIds,
        attributeSources: issue.scopeIds
          .map((id) => scopes.get(id))
          .filter(Boolean)
          .map((s) => ({
            path: s.sourcePath,
            section: s.selector.section,
            read: s.readStatus,
            parse: s.parseStatus,
          })),
        evidenceState: issue.evidence.length
          ? "empty"
          : issue.referenceIds.length
            ? "unresolved"
            : "not-found",
        locations: [
          ...new Set([
            ...e.identity.locationIds,
            ...issue.evidence.map((x) => x.locationId),
          ]),
        ].map((id) => locations.get(id)),
        references: issue.referenceIds.map((id) => {
          const ref = refs.get(id);
          return {
            ...ref,
            fromLocation: locations.get(ref.fromLocationId),
            toLocations: ref.toLocationIds.map((address) =>
              locations.get(address),
            ),
          };
        }),
      };
      yield (
        columns
          .map((k) =>
            csvCell(
              typeof row[k] === "object"
                ? JSON.stringify(row[k])
                : (row[k] ?? ""),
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
