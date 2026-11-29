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
      const project = snapshot({ ...reader.input, path, size }, context);
      project.runId = runId;
      if (reader.input.magic === "GIMPKGT")
        return lineEvidence(reader, project, options);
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
