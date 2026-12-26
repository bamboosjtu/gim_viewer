import { verifyIssueReport } from "../../../../contracts/validation-report-links.mjs";
import { sdkAliases } from "../../workspace-sdk.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { catalog, evaluateProject, evaluatePresence } from "@gim/validate-core";

const result = await build({
  stdin: {
    contents: [
      'export {substationEvidence} from "./adapters/substation.js";',
      'export {makeReport,exitStatus} from "./report.js";',
      'export {inventoryEvidence} from "./adapters/inventory.js";',
      'export {buildLineGimGraphFromTexts} from "@gim/powerline-core";',
      'export {lineInventoryHandoff} from "@gim/powerline-core/lineInventoryGraph.js";',
      'export {lineEvidence} from "./adapters/line.js";',
      'export {snapshot,EvidenceBuilder} from "./adapters/snapshot.js";',
      'export {emitIfcProperties} from "./adapters/ifc/properties.js";',
      'export {readIfcMetadata} from "./adapters/ifc/step.js";',
      'export {createEntryIndex, parseSourceDocument} from "@gim/gim-sdk/source";',
    ].join("\n"),
    resolveDir: import.meta.dirname + "/..",
  },
  bundle: true,
  platform: "node",
  format: "esm",
  alias: sdkAliases,
  write: false,
  banner: {
    js:
      "import {createRequire as createNodeRequire} from 'node:module'; const require = createNodeRequire(" +
      JSON.stringify(import.meta.url) +
      ");",
  },
  define: { GIM_SDK_VERSION: '"test"' },
});
const bundle = join(
  await mkdtemp(join(tmpdir(), "validate-adapter-test-")),
  "adapter.mjs",
);
await writeFile(bundle, result.outputFiles[0].contents);
const {
  substationEvidence,
  makeReport,
  exitStatus,
  inventoryEvidence,
  buildLineGimGraphFromTexts,
  lineInventoryHandoff,
  lineEvidence,
  snapshot,
  EvidenceBuilder,
  emitIfcProperties,
  readIfcMetadata,
  createEntryIndex,
  parseSourceDocument,
} = await import(pathToFileURL(bundle).href);
const identity = { sha256: "a".repeat(64), path: "example.gim" };
function reader(files) {
  return {
    paths: Object.keys(files),
    entryIndex: createEntryIndex(Object.keys(files)),
    readDocument: async (path) => parseSourceDocument(path, files[path]),
    readText: async (path) => files[path],
    readBytes: async (path) => Buffer.from(files[path]),
  };
}
const step = (guid, rows = "") =>
  [
    "ISO-10303-21;",
    "HEADER;",
    "FILE_SCHEMA(('IFC4'));",
    "ENDSEC;",
    "DATA;",
    "#1=IFCBUILDINGELEMENTPROXY('" +
      guid +
      "',$,'OilImmersedTransformer',$,$,$,$,$,$);",
    rows,
    "ENDSEC;",
    "END-ISO-10303-21;",
  ].join("\n");
const attachment = {
  "Data/project.cbm": "ENTITYNAME=F4System\nIFCFILE=model.ifc\nIFCGUID=TARGET",
};
const filters = { dimensions: ["attribute"] };

test("validation keeps original FAM values including embedded equals signs", async () => {
  const files = {
    "project.cbm": "ENTITYNAME=F4System\nOBJECTMODELPOINTER=device.dev",
    "device.dev": "TYPE=OilImmersedTransformer\nBASEFAMILY=device.fam",
    "device.fam": "[工程属性]\n工程中名称=label=主变=A\n[设计参数]\n无法解析",
  };
  const project = await substationEvidence(
    reader(files),
    snapshot(identity, { stage: "construction", modelType: "product" }),
    { filters },
  );
  const field = project.attributes.find((v) => v.keys.includes("工程中名称"));
  assert.equal(field.raw, "主变=A");
  assert.equal(
    project.scopeCoverage.find((s) => s.scopeId === field.scopeId).parseStatus,
    "ok",
  );
  assert.ok(
    project.scopeCoverage.some(
      (s) => s.selector.section === "设计参数" && s.parseStatus === "partial",
    ),
  );
});

test("the offline STEP reader preserves punctuation within a quoted property", () => {
  const source = step(
    "GUID",
    [
      "/* a quoted delimiter ';' in a comment */",
      "#2=IFCPROPERTYSINGLEVALUE('设备型号',$,IFCLABEL('A;B,''C''(#42)'),$);",
      "#3=IFCPROPERTYSET('PS',$,'技术属性',$,(#2));",
      "#4=IFCRELDEFINESBYPROPERTIES('REL',$,$,$,(#1),#3);",
    ].join("\n"),
  );
  const m = readIfcMetadata(source, "source.ifc");
  assert.equal(m.objects[0].propertySets[0].values[0].value, "A;B,'C'(#42)");
});

test("GIS current checks bind to each confirmed breaker part at its own occurrence", async () => {
  const files = {
    "project.cbm": "ENTITYNAME=F4System\nOBJECTMODELPOINTER=root.dev",
    "root.dev":
      "TYPE=GIS\nBASEFAMILY=host.fam\nSUBDEVICE0=first.dev\nSUBDEVICE1=second.dev\nSUBDEVICE2=separate.dev",
    "first.dev":
      "TYPE=ACPorcelainCircuitBreaker\nOBJECTROLE=part\nSYMBOLNAME=同名\nBASEFAMILY=first.fam",
    "second.dev":
      "TYPE=ACTankBreaker\nOBJECTROLE=part\nSYMBOLNAME=同名\nBASEFAMILY=second.fam",
    "separate.dev":
      "TYPE=ACPorcelainCircuitBreaker\nOBJECTROLE=independent\nSYMBOLNAME=同名\nBASEFAMILY=host.fam",
    "host.fam": "[设计参数]\n额定电流=ratedCurrent=99",
    "first.fam": "[设计参数]\n额定电流=ratedCurrent=35",
    "second.fam": "[设计参数]\n额定电流=ratedCurrent=35x",
  };
  const project = await substationEvidence(
    reader(files),
    snapshot(identity, { stage: "construction", modelType: "product" }),
    { filters },
  );
  const rows = evaluateProject(project, {
    scope: "substation-basic",
    filters,
  }).results.filter((r) => r.ruleId === "attribute.v1/组合电器 GIS/36");
  assert.deepEqual(rows.map((r) => [r.actual.raw, r.status]).sort(), [
    ["35", "PASS"],
    ["35x", "FAIL"],
  ]);
  assert.ok(
    rows.every(
      (r) =>
        r.target.level === "component" &&
        r.target.devices.some((p) => p.entityTypeId === "equipment:gis"),
    ),
  );
  assert.equal(new Set(rows.map((r) => r.target.id)).size, 2);
  const paths = new Map(
    project.locations.map((loc) => [loc.locationId, loc.path]),
  );
  assert.deepEqual(
    rows.flatMap((r) => r.evidence.map((e) => paths.get(e.locationId))).sort(),
    ["first.fam", "second.fam"],
  );
});

test("confirmed AC type and conflicting delivery declaration stay distinct for polarity", async () => {
  const files = {
    "CBM/project.cbm":
      "ENTITYNAME=F4System\nOBJECTMODELPOINTER=ground.dev\nBASEFAMILYPOINTER=ground.fam",
    "DEV/ground.dev": "TYPE=ACGroundSwitch\nSOLIDMODELS.NUM=0",
    "CBM/ground.fam": "[工程属性]\n极性=polarity=+",
  };
  const project = await substationEvidence(
    reader(files),
    snapshot(identity, { stage: "construction", modelType: "product" }),
    { filters },
  );
  const target = project.entities.find(
    (e) => e.entityTypeId === "equipment:acgroundswitch",
  );
  const status = () =>
    evaluateProject(project, {
      scope: "substation-basic",
      filters,
    }).results.find((r) => r.item === "极性" && r.target.id === target.id)
      .status;
  assert.equal(status(), "FAIL");
  project.context.objectContexts.push({
    targetId: target.id,
    origin: "delivery",
    conditions: { dcEquipment: true },
  });
  assert.equal(status(), "NEEDS_REVIEW");
});

test("wire group role and DEV/CBM family edges keep technical and engineering checks on distinct targets", async () => {
  const files = {
    "project.cbm": "SUBSYSTEM=f1.cbm\nENTITYNAME=Project",
    "f1.cbm": "ENTITYNAME=F1System\nSUBDEVICES.NUM=1\nSUBDEVICE0=f2.cbm",
    "f2.cbm": "ENTITYNAME=F2System\nSUBDEVICES.NUM=1\nSUBDEVICE0=f3.cbm",
    "f3.cbm": "ENTITYNAME=F3System\nSUBDEVICES.NUM=1\nSUBDEVICE0=group.cbm",
    "group.cbm":
      "ENTITYNAME=F4System\nGROUPTYPE=WIRE\nWIRETYPE=CONDUCTOR\nSUBDEVICES.NUM=2\nSUBDEVICE0=wire.cbm\nSUBDEVICE1=accessory.cbm",
    "wire.cbm":
      "ENTITYNAME=WIRE\nOBJECTMODELPOINTER=wire.dev\nBASEFAMILY=instance.fam",
    "wire.dev":
      "DEVICETYPE=WIRE\nBASEFAMILY=template.fam\nSOLIDMODEL0=monitor.dev\nSOLIDMODEL1=duplicate.dev",
    "monitor.dev":
      "DEVICETYPE=IMAGE_MONITORING\nBASEFAMILY=monitor.fam\nSOLIDMODEL0=wire.dev",
    "orphan.dev": "DEVICETYPE=IMAGE_MONITORING\nBASEFAMILY=monitor.fam",
    "a/duplicate.dev": "DEVICETYPE=IMAGE_MONITORING",
    "b/duplicate.dev": "DEVICETYPE=IMAGE_MONITORING",
    "monitor.fam": "像素=pixel=640×480",
    "template.fam":
      "20 ℃直流电阻=20dcResistance=0.2\n最大使用张力=maxtension=99",
    "instance.fam":
      "最大使用张力=maxtension=12.5\n20 ℃直流电阻=20dcResistance=not-a-number",
    "accessory.cbm":
      "ENTITYNAME=WIRE_DEVICE\nOBJECTMODELPOINTER=accessory.dev\nBASEFAMILY=damping-engineering.fam",
    "accessory.dev": "DEVICETYPE=DAMPER\nBASEFAMILY=damping-technical.fam",
    "damping-technical.fam":
      "适用导线外径范围=externalDiameterRange=10.00-15.00\n质量=vibrationDamperWeight=2.5",
    "damping-engineering.fam":
      "生产厂家=manufacturer=样例\n适用导线外径范围=externalDiameterRange=0",
  };
  const run = () =>
    lineEvidence(
      reader(files),
      snapshot(identity, { stage: "construction", modelType: "generic" }),
    );
  const project = await run();
  const report = evaluateProject(project, { scope: "line-basic", filters });
  const monitors = project.entities.filter(
    (entity) => entity.entityTypeId === "line:IMAGE_MONITORING",
  );
  assert.deepEqual(
    monitors.map((entity) => [entity.level, entity.sourceIds]),
    [["template", ["monitor.dev"]]],
  );
  assert.equal(
    report.results.find((r) => r.ruleId === "attribute.v1/图像监测装置/4")
      ?.status,
    "PASS",
  );
  const technical = report.results.find(
    (result) => result.ruleId === "attribute.v1/导线/4",
  );
  const engineering = report.results.find(
    (result) => result.ruleId === "attribute.v1/导线/11",
  );
  assert.deepEqual(
    [technical.status, technical.target.level, technical.actual.raw],
    ["PASS", "template", "0.2"],
  );
  assert.deepEqual(
    [engineering.status, engineering.target.level, engineering.actual.raw],
    ["PASS", "instance", "12.5"],
  );
  const range = report.results.find(
    (r) => r.ruleId === "attribute.v1/防振锤/5",
  );
  const maker = report.results.find(
    (r) => r.ruleId === "attribute.v1/防振锤/8",
  );
  assert.deepEqual(
    [range.status, range.target.level, range.actual.raw],
    ["PASS", "template", "10.00-15.00"],
  );
  assert.deepEqual(
    [maker.status, maker.target.level, maker.actual.raw],
    ["PASS", "instance", "样例"],
  );
  files["wire.dev"] = files["wire.dev"].replace(
    "DEVICETYPE=WIRE",
    "DEVICETYPE=GROUNDWIRE",
  );
  const conflict = await run();
  assert.ok(
    !conflict.entities.some(
      (entity) => entity.entityTypeId === "line:CONDUCTOR",
    ),
  );
  assert.ok(conflict.unidentifiedSourceIds.includes("wire.cbm"));
});

test("GUID match narrows two same-named IFC models to the unique object", async () => {
  const files = {
    ...attachment,
    "A/model.ifc": step("TARGET"),
    "B/model.ifc": step("OTHER"),
  };
  const project = await substationEvidence(
    reader(files),
    snapshot(identity, {}),
    { filters },
  );
  const ref = project.references.find((r) => r.field === "IFCFILE");
  assert.equal(ref.status, "resolved");
  const [id] = ref.toLocationIds;
  assert.equal(ref.toLocationIds.length, 1);
  const loc = project.locations.find((x) => x.locationId === id);
  assert.deepEqual(
    [loc.path, loc.address.kind, loc.address.expressId],
    ["A/model.ifc", "ifc", 1],
  );
  assert.ok(
    !project.diagnostics.some((d) => d.referenceIds.includes(ref.referenceId)),
  );
  files["B/model.ifc"] = step("OTHER").replace("END-ISO-10303-21;", "");
  const partial = await substationEvidence(
    reader(files),
    snapshot(identity, {}),
    { filters },
  );
  assert.equal(
    partial.references.find((r) => r.field === "IFCFILE").status,
    "ambiguous",
  );
  files["B/model.ifc"] = step("TARGET");
  const duplicate = await substationEvidence(
    reader(files),
    snapshot(identity, {}),
    { filters },
  );
  assert.equal(
    duplicate.references.find((r) => r.field === "IFCFILE").status,
    "ambiguous",
  );
  files["A/model.ifc"] = step("DIFFERENT");
  files["B/model.ifc"] = step("OTHER");
  const absent = await substationEvidence(
    reader(files),
    snapshot(identity, {}),
    { filters },
  );
  assert.equal(
    absent.references.find((r) => r.field === "IFCFILE").status,
    "missing",
  );
});

test("IFC property roles preserve set names and distinguish empty and deferred scopes", async () => {
  const files = {
    ...attachment,
    "A/model.ifc": step(
      "TARGET",
      [
        "#2=IFCPROPERTYSINGLEVALUE('工程中名称',$,IFCLABEL('主变1'),$);",
        "#3=IFCPROPERTYSET('PS',$,'Engineering',$,(#2,#8));",
        "#8=IFCPROPERTYSINGLEVALUE('TYPE',$,IFCLABEL('OilImmersedTransformer'),$);",
        "#4=IFCRELDEFINESBYPROPERTIES('REL',$,$,$,(#1),#3);",
        "#5=IFCPROPERTYSINGLEVALUE('设备型号',$,IFCLABEL('T1'),$);",
        "#6=IFCPROPERTYSET('MAN',$,'Pset_ManufacturerTypeInformation',$,(#5));",
        "#7=IFCRELDEFINESBYPROPERTIES('REL2',$,$,$,(#1),#6);",
      ].join("\n"),
    ),
  };
  const run = () =>
    substationEvidence(
      reader(files),
      snapshot(identity, { stage: "construction", modelType: "product" }),
      { filters },
    );
  const p = await run();
  assert.ok(
    p.attributes.some(
      (a) =>
        a.propertySetName === "Engineering" && a.propertyRole === "engineering",
    ),
  );
  assert.ok(
    p.attributes.some(
      (a) =>
        a.propertySetName === "Pset_ManufacturerTypeInformation" &&
        a.propertyRole === "technical",
    ),
  );
  const result = evaluateProject(p, { scope: "substation-basic", filters });
  for (const key of [
    "substation.transformer.projectName.present",
    "substation.transformer.model.whenProvided",
  ])
    assert.equal(result.results.find((r) => r.ruleId === key)?.status, "PASS");
  files["A/model.ifc"] = step("TARGET");
  function propertyScopes() {
    const p = snapshot(identity, {});
    const model = readIfcMetadata(files["A/model.ifc"], "A/model.ifc");
    const [object] = model.objects;
    const address = {
      kind: "ifc",
      modelId: object.modelId,
      expressId: object.expressId,
    };
    emitIfcProperties(
      new EvidenceBuilder(p),
      object,
      "target",
      model.schema,
      "source",
      address,
    );
    return p.scopeCoverage;
  }
  const empty = { scopeCoverage: propertyScopes() };
  assert.ok(
    empty.scopeCoverage.some(
      (s) =>
        s.selector.propertySetsEmpty &&
        s.parseStatus === "ok" &&
        s.selector.applicability === "instance",
    ),
  );
  files["A/model.ifc"] = step(
    "TARGET",
    "#2=IFCRELDEFINESBYPROPERTIES('REL',$,$,$,(#1),#99);",
  );
  const deferred = { scopeCoverage: propertyScopes() };
  assert.ok(!deferred.scopeCoverage.some((s) => s.selector.propertySetsEmpty));
  assert.ok(
    deferred.scopeCoverage.some(
      (s) =>
        s.selector.capability === "ifc-properties" &&
        s.parseStatus === "partial",
    ),
  );
  const rule = structuredClone(
    catalog.rules.find(
      (r) => r.ruleId === "substation.transformer.projectName.present",
    ),
  );
  rule.requirement = "required";
  rule.examples[1].expected = "FAIL";
  function required(scopes) {
    const p = snapshot(identity, {
      stage: "construction",
      modelType: "product",
    });
    p.entities.push({
      id: "target",
      level: "instance",
      entityTypeId: rule.entityTypeId,
      discipline: "substation",
      sourceIds: ["source"],
      devices: [],
    });
    p.scopeCoverage = scopes;
    return evaluateProject(p, {
      scope: "substation-basic",
      filters,
      catalog: { version: "v1", rules: [rule] },
    }).results[0].status;
  }
  assert.equal(required(empty.scopeCoverage), "FAIL");
  assert.equal(required(deferred.scopeCoverage), "NEEDS_REVIEW");
});

test("raw malformed R endpoints fail even when permissive parsing finds both nodes", async () => {
  const files = {
    "project.cbm": "SUBSYSTEM=f1.cbm\nENTITYNAME=Project",
    "f1.cbm": "ENTITYNAME=F1System\nSUBDEVICE0=f2.cbm\nSUBDEVICES.NUM=1",
    "f2.cbm": "ENTITYNAME=F2System\nSUBDEVICE0=f3.cbm\nSUBDEVICES.NUM=1",
    "f3.cbm": "ENTITYNAME=F3System\nSUBDEVICE0=tower.cbm\nSUBDEVICES.NUM=1",
    "tower.cbm":
      "ENTITYNAME=F4System\nGROUPTYPE=TOWER\nTOWERS.NUM=1\nTOWER0=structure.cbm",
    "structure.cbm":
      "ENTITYNAME=Tower_Device\nOBJECTMODELPOINTER=structure.dev",
    "structure.dev": "DEVICETYPE=TOWER\nSOLIDMODEL0=a.mod",
    "a.mod":
      "HNum,1\nH,2000,Body1\nBody1\nP,12,0,0,0\nP,2,1,0,0\nR,12x,2,S,M\nR,12,2,S,M\nR,9007199254740992,2,S,M",
  };
  const p = await lineEvidence(
    reader(files),
    snapshot(identity, { stage: "preliminary", modelType: "generic" }),
  );
  const rows = evaluateProject(p, {
    scope: "line-basic",
    filters: { dimensions: ["geometry"] },
  }).results.filter((r) => r.ruleId === "line.tower.template.rodEndpoints");
  assert.equal(rows.length, 3);
  assert.equal(rows.find((r) => r.actual.raw === "R,12,2,S,M").status, "PASS");
  for (const row of rows.filter((r) => r.actual.raw !== "R,12,2,S,M"))
    assert.equal(row.status, "FAIL");
  assert.equal(
    p.locations.find((l) => l.address.recordType === "R").address.line,
    6,
  );
});

test("line handoff uses the loaded CBM graph, reads owned evidence and matches standalone validation", async () => {
  const input = {...identity, magic: "GIMPKGT"}, context = {discipline:"line", defaults:{stage:"construction"}};
  const files = {
    "project.cbm":"SUBSYSTEM=tower.cbm",
    "tower.cbm":"ENTITYNAME=F4System\nGROUPTYPE=TOWER\nTOWER0=body.cbm\nBASE0=base.cbm",
    "body.cbm":"ENTITYNAME=Tower_Device\nBASEFAMILY=tower.fam\nOBJECTMODELPOINTER=tower.dev",
    "base.cbm":"ENTITYNAME=Tower_Device\nBASEFAMILY=base.fam",
    "tower.dev":"DEVICETYPE=TOWER\nBASEFAMILY=template.fam",
    "tower.fam":"呼高=NOMINALHEIGHT=0",
    "base.fam":"杆塔编号=TOWERNUMBER=基础",
    "template.fam":"杆塔编号=TOWERNUMBER=模板"
  };
  const graph = buildLineGimGraphFromTexts(Object.entries(files).map(([path,text])=>({path,text})));
  const inventory = {...input,...lineInventoryHandoff(graph)};
  const reads=[];
  const source={...reader(files),input,readText:async path=>{reads.push(path);return files[path]}};
  const handoff = await inventoryEvidence(source,snapshot(input,context),{inventory});
  assert.ok(!reads.some(path=>path.endsWith(".cbm")));
  const offline = await inventoryEvidence(source,snapshot(input,context),{});
  assert.deepEqual(handoff.entities,offline.entities);
  assert.deepEqual(handoff.attributes,offline.attributes);
  for (const scope of [undefined, "line-basic"]) {
    const report = makeReport(handoff, { scope });
    assert.deepEqual(report, makeReport(offline, { scope }));
    assert.equal(report.schemaVersion, 1);
    assert.equal(report.reportProfile, "local-issues");
    assert.equal(report.assessment, "attribute-presence");
    assert.deepEqual(report.context.filters.dimensions, ["attribute"]);
    assert.equal(report.pendingCount, handoff.pending.length);
    assert.equal(report.context.deliveryProfile?.id, scope);
    assert.ok(report.summary.checkedRuleCount > 0);
    assert.ok(report.failedEntities.length > 0);
    assert.ok(!("results" in report));
    verifyIssueReport(report);
  }
  const result = evaluatePresence(handoff);
  assert.deepEqual(result,evaluatePresence(offline));
  const tower=result.failedEntities.find(e=>e.identity.id==="tower:tower.cbm");
  assert.ok(tower.missingAttributes.includes("杆塔编号"));
  assert.ok(!tower.missingAttributes.includes("呼高"));
  assert.equal(handoff.attributes.find(a=>a.raw==="模板").section,"模板技术属性");
  await assert.rejects(inventoryEvidence(source,snapshot(input,context),{inventory:{...inventory,magic:"GIMPKGS"}}),/不匹配/);
  await assert.rejects(inventoryEvidence(source,snapshot(input,context),{inventory:{...inventory,recognitionVersion:"line-map-v1"}}),/重新生成/);
});

test("a partial line inventory reports its unresolved source while retaining independently identified towers", async () => {
  const files = {
    "project.cbm": "SUBSYSTEM=a.cbm\nSUBSYSTEM=b.cbm\nSUBSYSTEM=missing.cbm",
    "a.cbm": "ENTITYNAME=F4System\nGROUPTYPE=TOWER\nTOWER0=shared.cbm",
    "b.cbm": "ENTITYNAME=F4System\nGROUPTYPE=TOWER\nTOWER0=shared.cbm",
    "shared.cbm": "ENTITYNAME=Tower_Device\nBASEFAMILY=shared.fam",
    "shared.fam": "呼高=NOMINALHEIGHT=0",
  };
  const input={...identity,magic:"GIMPKGT"};
  const project=await inventoryEvidence({...reader(files),input},snapshot(input,{discipline:"line",defaults:{stage:"preliminary"}}),{});
  const report=makeReport(project,{});
  assert.equal(exitStatus(report),3);
  assert.equal(report.runStatus,"PARTIAL");
  assert.equal(report.pendingCount,1);
  assert.equal(report.summary.candidateEntityCount,2);
  assert.deepEqual(report.failedEntities.map(e=>e.identity.id).sort(),["tower:a.cbm","tower:b.cbm"]);
  assert.ok(report.failedEntities.every(e=>!e.missingAttributes.includes("呼高")));
  const diagnostic=report.diagnostics.find(d=>d.code==="line-inventory-incomplete");
  assert.ok(report.locations.some(l=>diagnostic.locationIds.includes(l.locationId) && l.path==="project.cbm" && l.address.field==="SUBSYSTEM"));
});

test("required fields fail when absent, unreadable or truncated", async () => {
  async function verify(readText) {
    const p = snapshot({...identity, magic:"GIMPKGS"}, {discipline:"substation", defaults:{stage:"construction"}});
    const inventory = {sha256:p.input.sha256, magic:p.input.magic, recognitionVersion:"sample", complete:true,
      entities:[{id:"main", name:"一号主变", level:"instance", entityTypeId:"equipment:oilimmersedtransformer", sourceIds:["dev:1"]}],
      families:[{sourceId:"dev:1",path:"body.fam"}], ownership:[["dev:1","main"]], blockedSources:[], pending:[], ifcPaths:[]};
    await inventoryEvidence({input:p.input, readText},p,{inventory});
    return evaluatePresence(p);
  }
  for (const text of ["", "[工程属性]\n工程中名称=PROJECTNAME=一号主变"]) {
    const r = await verify(async () => text);
    assert.ok(r.failedEntities[0].missingAttributes.includes("设备型号"));
  }
  for (const read of [async () => {throw Error("unreadable");}, async () => "[工程属性]\n[truncated"]) {
    const r = await verify(read);
    assert.equal(r.summary.failedEntityCount,1);
    assert.ok(r.failedEntities[0].missingAttributes.includes("设备型号"));
    assert.deepEqual(r.failedEntities[0].failureKinds,["EVIDENCE_UNAVAILABLE"]);
  }
});

test("a missing inventory version never selects a different assessment", () => {
  const p = snapshot({ ...identity, magic: "GIMPKGS" }, { discipline: "substation" });
  for (const recognitionVersion of [undefined, null, "", "   "]) {
    assert.throws(() => makeReport({ ...p, recognitionVersion }, {}), /实体清单/);
  }
});

test("IFC attribute validation reads STEP once and binds only the selected object", async () => {
  const input = { ...identity, magic: "GIMPKGS" };
  const file = "A/model.ifc";
  const text = step("TARGET", [
    "#2=IFCPROPERTYSINGLEVALUE('设备型号',$,IFCLABEL('T1'),$);",
    "#3=IFCPROPERTYSET('PS',$,'Technical',$,(#2));",
    "#4=IFCRELDEFINESBYPROPERTIES('REL',$,$,$,(#1),#3);",
  ].join("\n"));
  const model = readIfcMetadata(text, file);
  const sid = "ifc:" + JSON.stringify([model.modelId, 1]);
  const inventory = { ...input, recognitionVersion: "v1", complete: true,
    entities:[{id:"main", level:"instance", name:"主变", entityTypeId:"equipment:oilimmersedtransformer", sourceIds:[sid]}],
    ownership:[[sid,"main"]], families:[], pending:[], blockedSources:[], ifcPaths:[file] };
  let reads = 0;
  const p = await inventoryEvidence({input, readBytes:async path => {
    assert.equal(path, file);
    reads++;
    return Buffer.from(text);
  }}, snapshot(input,{discipline:"substation", defaults:{stage:"construction"}}), { inventory });
  assert.equal(reads, 1);
  assert.ok(p.attributes.some(a => a.entityId === "main" && a.normalizedValue === "T1"));
  assert.ok(!p.scopeCoverage.some(s => s.selector.capability === "ifc-geometry"));
  const report = makeReport(p, {});
  assert.ok(report.summary.checkedRuleCount > 0);
  assert.ok(report.failedEntities.length);
  assert.ok(!report.failedEntities[0].missingAttributes.includes("设备型号"));
  verifyIssueReport(report);
});
