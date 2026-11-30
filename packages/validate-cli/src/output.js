import { packEntityTargets } from "../../../contracts/validation-report-links.mjs";
import { randomUUID } from "node:crypto";
import { open, rename, rm, stat, mkdir } from "node:fs/promises";
import { dirname, basename, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

export const columns =
  "schemaVersion,reportProfile,runId,addressContractVersion,sdkVersion,inputPath,inputSha256,inputMagic,ruleSetEdition,ruleSetVersion,ruleSetFingerprint,catalogFingerprint,evaluatorVersion,readerVersion,protocolVersion,runStatus,qualityStatus,deliveryProfileId,deliveryProfileFingerprint,resultId,ruleId,entityTypeId,targetLevel,targetId,dimension,item,status,severity,path,line,expected,actual,reason,sourceRef,evidence,references,diagnosticIds,target,scopeIds,effectiveContext".split(
    ",",
  );
function csvCell(v) {
  const s = v == null ? "" : String(v);
  return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
}
const issueColumns = [
  "displayName",
  "item",
  "entityId",
  "entityKey",
  "displayTypeName",
  "discipline",
  "level",
  "ownerId",
  "directParentId",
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
function* issueCsv(r) {
  yield issueColumns.join(",") + "\r\n";
  const locations = new Map(r.locations.map((l) => [l.locationId, l])),
    refs = new Map(r.references.map((x) => [x.referenceId, x]));
  for (const e of r.failedEntities)
    for (const issue of e.issues) {
      const row = {
        ...e,
        ...e.identity,
        ownerId: e.relationships.ownerId,
        directParentId: e.relationships.directParentId,
        ...issue,
        entityId: e.identity.id,
        locations: [
          ...new Set([
            ...e.identity.locationIds,
            ...issue.evidence.map((x) => x.locationId),
          ]),
        ].map((id) => locations.get(id)),
        references: issue.referenceIds.map((id) => refs.get(id)),
      };
      yield (
        issueColumns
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
export function* csvLines(r) {
  if (r.schemaVersion === 2) {
    yield* issueCsv(r);
    return;
  }
  yield columns.join(",") + "\r\n";
  const locations = new Map(r.locations.map((x) => [x.locationId, x]));
  const refs = new Map(r.references.map((x) => [x.referenceId, x]));
  const head = {
    ...r,
    addressContractVersion: r.addressContract.version,
    sdkVersion: r.addressContract.sdkVersion,
    inputPath: r.input.path,
    inputSha256: r.input.sha256,
    inputMagic: r.input.magic,
    ruleSetEdition: r.ruleSet.edition,
    ruleSetVersion: r.ruleSet.version,
    ruleSetFingerprint: r.ruleSet.fingerprint,
    qualityStatus: r.summary.qualityStatus,
    deliveryProfileId: r.context.deliveryProfile?.id,
    deliveryProfileFingerprint: r.context.deliveryProfile?.fingerprint,
  };
  for (const result of r.results) {
    const evidence = result.evidence.map((e) => ({
      ...e,
      location: locations.get(e.locationId),
    }));
    const references = result.referenceIds.map((id) => {
      const ref = refs.get(id);
      return {
        ...ref,
        fromLocation: locations.get(ref.fromLocationId),
        toLocations: ref.toLocationIds.map((k) => locations.get(k)),
      };
    });
    const first = evidence[0]?.location;
    const row = {
      ...head,
      ...result,
      targetLevel: result.target.level,
      targetId: result.target.id,
      path: first?.path,
      line: first?.address.line,
      evidence,
      references,
    };
    for (const key of [
      "expected",
      "actual",
      "target",
      "effectiveContext",
      "sourceRef",
      "evidence",
      "references",
      "diagnosticIds",
      "scopeIds",
    ])
      row[key] = JSON.stringify(row[key]);
    yield columns.map((k) => csvCell(row[k])).join(",") + "\r\n";
  }
}
export function* jsonChunks(r) {
  yield "{";
  let first = true;
  for (const [key, value] of Object.entries(
    r.schemaVersion === 2 ? r : packEntityTargets(r),
  )) {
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
