import { inventoryEvidence } from "./adapters/inventory.js";
import { stat } from "node:fs/promises";
import { withArchive } from "./readers/archive.js";
import { snapshot } from "./adapters/snapshot.js";
import { substationEvidence } from "./adapters/substation.js";
import { lineEvidence } from "./adapters/line.js";

export async function readProjectSnapshot(path, context = {}, options = {}) {
  const size = (await stat(path)).size;
  return withArchive(
    path,
    async (reader, runId) => {
      if (
        options.expectedSha256 &&
        options.expectedSha256 !== reader.input.sha256
      )
        throw new Error("源文件已变化，请重新打开工程后校验");
      const project = snapshot({ ...reader.input, path, size }, context);
      project.runId = runId;
      const scope = options.scope;
      const discipline = archiveDiscipline(reader, options.hostDiscipline);
      if (scope && scope.discipline !== discipline)
        throw new Error("交付配置与工程专业不匹配");
      project.context.discipline = discipline;
      if (!options.deepEvidence)
        return inventoryEvidence(reader, project, options);
      if (discipline === "line") return lineEvidence(reader, project, options);
      return substationEvidence(reader, project, options);
    },
    options,
  );
}
export { withArchive };
export { archiveFiles } from "./readers/files.js";
export { extractProcess } from "./readers/process.js";

export { makeReport, exitStatus } from "./report.js";
export { publishReport, csvLines, jsonChunks, columns } from "./output.js";

export { readIfcMetadata } from "./adapters/ifc/step.js";
export { withIfcEngine, evaluateIfcShape } from "./adapters/ifc/geometry.js";

function archiveDiscipline(reader, hostDiscipline) {
  if (reader.input.magic === "GIMPKGT") return "line";
  if (reader.input.magic === "GIMPKGS") return "substation";
  if (hostDiscipline === "line" || hostDiscipline === "substation")
    return hostDiscipline;
  // A bare archive may still contain an unambiguous engineering layout.
  if (reader.paths.some((p) => /\.ifc$/i.test(p))) return "substation";
  const folders = new Set(
    reader.paths.flatMap((path) =>
      path.replaceAll("\\", "/").split("/").slice(0, -1),
    ),
  );
  if (["Cbm", "Dev", "Mod"].every((part) => folders.has(part))) return "line";
  if (
    ["CBM", "DEV", "MOD"].every((part) => folders.has(part)) ||
    reader.paths.some((p) => /(?:^|\/)FileDevRelation\.cbm$/i.test(p))
  )
    return "substation";
  throw new Error("归档未能识别为变电或线路工程，无法确定校验规则集");
}
