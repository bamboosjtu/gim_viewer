#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { profiles } from "@gim/validate-core";
import { readProjectSnapshot } from "./index.js";
import { makeReport, exitStatus } from "./report.js";
import { publishReport } from "./output.js";
import { readProfile, commandOptions } from "./options.js";
const controller = new AbortController();
const cancel = () => controller.abort(new Error("校验已取消"));
// The desktop launcher owns this pipe. EOF also covers an unexpected host exit.
const managed = process.env.GIM_VALIDATE_PARENT_PIPE === "1";
if (managed) {
  process.stdin.once("end", cancel);
  process.stdin.resume();
}
process.once("SIGINT", cancel);
process.once("SIGTERM", cancel);
try {
  const args = commandOptions(process.argv.slice(2));
  if (args.help)
    console.log(
      "validateCLI <工程.gim> [--expected-sha256 SHA256] [--stage preliminary|construction] [--scope ID|文件.json] [--inventory 已加载工程清单.json] [--dimension attribute] [--entity-type ID] [--format json|csv] [--out 路径]",
    );
  else if (args.version) console.log("validateCLI 0.1.0");
  else {
    if (managed && !args.inventory) throw Error("缺少当前工程实体清单");
    const inventory = args.inventory
      ? JSON.parse(await readFile(args.inventory, "utf8"))
      : undefined;
    const profile = await readProfile(args.scope);
    const project = await readProjectSnapshot(
      args.input,
      { defaults: args.defaults, designStage: args.defaults.stage },
      {
        signal: controller.signal,
        inventory,
        filters: args.filters,
        scope: profile,
        // The native host derives this from its authorized project identity, not the dialog.
        hostDiscipline:
          managed && args.expectedSha256 ? profile?.discipline : undefined,
        expectedSha256: args.expectedSha256,
      },
    );
    if (
      profile?.input &&
      (profile.input.sha256 !== project.input.sha256 ||
        profile.input.magic !== project.input.magic)
    )
      throw new Error("交付配置与源工程不匹配");
    const report = makeReport(project, {
      scope:
        profile ??
        profiles.find((p) => p.id === project.context.discipline + "-basic"),
      filters: args.filters,
    });
    await publishReport(report, {
      ...args,
      signal: controller.signal,
      protectedPaths: [
        args.input,
        ...(args.inventory ? [args.inventory] : []),
        ...(/\.json$/i.test(args.scope ?? "") ? [args.scope] : []),
      ],
    });
    if (!managed)
      for (const diagnostic of report.diagnostics)
        console.error(JSON.stringify(diagnostic));
    console.error(
      JSON.stringify({
        runId: report.runId,
        runStatus: report.runStatus,
        ...report.summary,
        diagnostics: report.diagnostics.length,
      }),
    );
    process.exitCode = exitStatus(report);
  }
} catch (error) {
  if (error.runId) {
    const {
      runId,
      stage,
      operation,
      pathKind,
      osCode,
      entriesWritten,
      code,
      exitCode,
      signal,
      entryId,
    } = error;
    console.error(
      JSON.stringify({
        runId,
        stage,
        operation,
        pathKind,
        osCode,
        entriesWritten,
        code,
        exitCode,
        signal,
        entryId,
      }),
    );
  } else console.error(error.message);
  process.exitCode = 2;
} finally {
  if (managed) {
    process.stdin.off("end", cancel);
    process.stdin.pause();
  }
  process.off("SIGINT", cancel);
  process.off("SIGTERM", cancel);
}
