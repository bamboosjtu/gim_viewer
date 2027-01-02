import { verifyIssueReport } from "../../../../contracts/validation-report-links.mjs";
import { sdkAliases } from "../../workspace-sdk.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { evaluatePresence } from "@gim/validate-core";
import { commandOptions } from "../options.js";

test("distinguishes an unknown filter from an empty selection of a known type",()=>{
  assert.throws(()=>commandOptions(["example.gim","--entity-type","equipment:badID"]),/未知实体类型/);
  assert.deepEqual(commandOptions(["example.gim","--entity-type","component:hv_bushing"]).filters.entityTypes,["component:hv_bushing"]);
});

const result = await build({
  stdin: {
    contents: [
      'export {makeReport,exitStatus} from "./report.js";',
      'export {inventoryEvidence} from "./adapters/inventory.js";',
      'export {buildLineGimGraphFromTexts} from "@gim/powerline-core";',
      'export {lineInventoryHandoff} from "@gim/powerline-core/lineInventoryGraph.js";',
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
  makeReport,
  exitStatus,
  inventoryEvidence,
  buildLineGimGraphFromTexts,
  lineInventoryHandoff,
  snapshot,
  EvidenceBuilder,
  emitIfcProperties,
  readIfcMetadata,
  createEntryIndex,
  parseSourceDocument,
} = await import(pathToFileURL(bundle).href);
const identity = { sha256: "a".repeat(64), path: "example.gim" };
async function stationReport(files,stage="construction") {
  const input={...identity,magic:"GIMPKGS"};
  const project=await inventoryEvidence({...reader(files),input},snapshot(input,{discipline:"substation",defaults:{stage}}),{});
  const report=makeReport(project,{});
  verifyIssueReport(report);
  return report;
}

test("locates dangling child and physical file references without inventing attribute rules",async()=>{
  const report=await stationReport({
    "project.cbm":"ENTITYNAME=Device\nOBJECTMODELPOINTER=unit.dev\nSUBDEVICE0=missing/child.cbm",
    "unit.dev":"SOLIDMODELS.NUM=1\nSOLIDMODEL0=parts.phm",
    "parts.phm":"SOLIDS.NUM=2\nSOLIDS0=body.mod\nSOLIDS1=absent.stl",
    "body.mod":'<Device><Entities><Entity ID="1"><Cylinder/></Entity><Entity ID="2"><Cylinder/><TransformMatrix Value="1,0,0,0,0,1,0,0,0,0,1,0,900000000,0,0,1"/></Entity></Entities></Device>',
  });
  for(const [code,value] of [["missing-reference","SUBDEVICE0=missing/child.cbm"],["geometry-missing-dependency","SOLIDS1=absent.stl"],["mod-coordinate-precision","900000000"]]){
    const issue=report.diagnostics.find(d=>d.code===code);
    assert.ok(issue?.message.includes(value),code);
    assert.ok(issue.locationIds.length);
  }
  assert.equal(report.summary.failedRuleCount,0);
});
test("spatial IFC is informational, while broken shape references retain their address",async()=>{
  const pure=step("x").replace(/#1=IFCBUILDINGELEMENTPROXY[^;]+;/,"#1=IFCPROJECT('p',$,$,$,$,$,$,$,$);#2=IFCSITE('s',$,$,$,$,$,$);");
  const report=await stationReport({"project.cbm":"IFC0=s.ifc","s.ifc":pure});
  assert.ok(report.diagnostics.some(d=>d.code==="ifc-spatial-only"&&d.severity==="info"));
  const broken=await stationReport({"project.cbm":"IFC0=s.ifc","s.ifc":pure.replace("#2=IFCSITE('s',$,$,$,$,$,$)","#2=IFCSITE('s',$,$,$,$,$,#31)")});
  assert.ok(broken.diagnostics.some(d=>d.code==="ifc-missing-representation"&&d.message.includes("#31")));
});

test("an unconfigured mechanism contributes no issues or internal annotations to the report",async()=>{
  const files={
    "project.cbm":"ENTITYNAME=F4SYSTEM\nOBJECTMODELPOINTER=sw.dev",
    "sw.dev":"TYPE=ACIsolatingSwitch\nSUBDEVICE0=drive.dev\nBASEFAMILY=owner.fam",
    "drive.dev":"TYPE=OperatingMechanismBox\nSYMBOLNAME=主刀操作机构箱\nBASEFAMILY=drive.fam",
    "owner.fam":"[设计参数]\n型号=MODEL=仅上级型号",
    "drive.fam":"[设计参数]\n操作机构型式=TYPEFORM=电动\n[工程信息]\n型号=MODEL=仅实例显示值",
  };
  const report=await stationReport(files);
  assert.ok(!("componentReview" in report));
  assert.ok(!("componentCoverage" in report.summary));
  assert.ok(!report.failedEntities.flatMap(e=>e.issues).some(i=>i.subject));
  assert.ok(!report.locations.some(l=>l.path==="drive.fam"));
});

test("a bushing is checked at its own level in physical and attribute-only subtrees",async()=>{
  const files={
    "project.cbm":"ENTITYNAME=F4SYSTEM\nOBJECTMODELPOINTER=main.dev\nSUBDEVICE0=b.cbm",
    "main.dev":"TYPE=OilImmersedTransformer",
    "b.cbm":"ENTITYNAME=PARTINDEX\nOBJECTMODELPOINTER=b.dev",
    "b.dev":"TYPE=HVBushing\nBASEFAMILY=b.fam",
    "b.fam":"[设计参数]\n型式=TYPEFORM=\n额定电流=CURRENT=",
  };
  for(const children of ["","\nSUBDEVICE0=b.dev"]){
    const data={...files,"main.dev":files["main.dev"]+children};
    const empty=await stationReport(data);
    const filled=await stationReport({...data,"b.fam":"[设计参数]\n型式=TYPEFORM=abc\n额定电流=CURRENT=200"});
    const partIssues=r=>r.failedEntities.flatMap(e=>e.issues.filter(i=>i.subject?.level==="component"));
    assert.equal(partIssues(empty).length,2);
    assert.equal(partIssues(filled).length,0);
    assert.equal(empty.summary.checkedRuleCount,filled.summary.checkedRuleCount);
    assert.equal(partIssues(await stationReport(data,"preliminary")).length,1);
  }
  const ambiguous=await stationReport({...files,"main.dev":files["main.dev"]+"\nSUBDEVICE0=b.dev\nSUBDEVICE1=b.dev"});
  assert.equal(ambiguous.runStatus,"PARTIAL");
  assert.ok(!ambiguous.failedEntities.flatMap(e=>e.issues).some(i=>i.subject));
  assert.ok(ambiguous.diagnostics.some(x=>x.code==="ambiguous-component"));
});

test("missing declared slots, broken references and incomplete IFC enumeration survive zero issues",async()=>{
  for(const [files,reason] of [
    [{"project.cbm":"SUBSYSTEMS.NUM=1"},"missing-slot"],
    [{"project.cbm":"SUBSYSTEM0=lost.cbm"},"missing-reference"],
    [{"project.cbm":"IFC0=a.ifc","a.ifc":step("X").replace(/IFCBUILDINGELEMENTPROXY[^;]+/,"IFCBUILDINGELEMENTPROXY('X',$)")},"ifc-enumeration-incomplete"],
    [{"project.cbm":"IFC0=a.ifc","a.ifc":step("X").split("END-ISO")[0]},"ifc-enumeration-incomplete"],
    [{"project.cbm":"OBJECTMODELPOINTER=a.dev","a.dev":"TYPE=OilImmersedTransformer\nBASEFAMILY=missing.fam"},"missing-reference"],
  ]){
    const report=await stationReport(files);
    assert.equal(report.runStatus,"PARTIAL",reason);
    assert.ok(report.diagnostics.some(x=>x.code===reason),reason);
    assert.equal(exitStatus(report),3);
  }
});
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
test("validation keeps original FAM values including embedded equals signs", async () => {
  const files = {
    "project.cbm": "ENTITYNAME=F4System\nOBJECTMODELPOINTER=device.dev",
    "device.dev": "TYPE=OilImmersedTransformer\nBASEFAMILY=device.fam",
    "device.fam": "[工程属性]\n工程中名称=label=主变=A\n[设计参数]\n无法解析",
  };
  const input = { ...identity, magic: "GIMPKGS" };
  const project = await inventoryEvidence(
    { ...reader(files), input },
    snapshot(input, { discipline: "substation", defaults: { stage: "construction" } }),
    {},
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

test("IFC property roles preserve set names and distinguish empty and deferred scopes", async () => {
  const files = {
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
  const p = propertyEvidence();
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
  assert.equal(p.attributes.find((a) => a.keys.includes("设备型号")).normalizedValue, "T1");
  files["A/model.ifc"] = step("TARGET");
  function propertyEvidence() {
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
    return p;
  }
  const empty = propertyEvidence();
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
  const deferred = propertyEvidence();
  assert.ok(!deferred.scopeCoverage.some((s) => s.selector.propertySetsEmpty));
  assert.ok(
    deferred.scopeCoverage.some(
      (s) =>
        s.selector.capability === "ifc-properties" &&
        s.parseStatus === "partial",
    ),
  );
  for (const project of [empty, deferred]) {
    project.context.defaults = {stage:"construction"};
    project.entities.push({
      id:"target", name:"主变", level:"instance", discipline:"substation",
      entityTypeId:"equipment:oilimmersedtransformer", sourceIds:["source"],
    });
    const row = evaluatePresence(project).failedEntities[0];
    assert.equal(row.issues.find(i=>i.item==="设备型号").failureKind, "RULE_VIOLATION");
  }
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
  async function verify(readText, status = 1) {
    const p = snapshot({...identity, magic:"GIMPKGS"}, {discipline:"substation", defaults:{stage:"construction"}});
    const inventory = {sha256:p.input.sha256, magic:p.input.magic, recognitionVersion:"sample", complete:true,
      entities:[{id:"main", name:"一号主变", level:"instance", entityTypeId:"equipment:oilimmersedtransformer", sourceIds:["dev:1"]}],
      families:[{sourceId:"dev:1",path:"body.fam"}], ownership:[["dev:1","main"]], pending:[], ifcPaths:[]};
    await inventoryEvidence({input:p.input, readText},p,{inventory});
    const report = makeReport(p, {});
    verifyIssueReport(report);
    assert.equal(exitStatus(report), status);
    assert.deepEqual(report.failedEntities[0].failureKinds, ["RULE_VIOLATION"]);
    return report;
  }
  for (const text of ["", "[工程属性]\n工程中名称=PROJECTNAME=一号主变"]) {
    const r = await verify(async () => text);
    assert.ok(r.failedEntities[0].missingAttributes.includes("设备型号"));
  }
  for (const read of [async () => {throw Error("unreadable");}, async () => "[工程属性]\n[truncated"]) {
    const r = await verify(read,3);
    assert.equal(r.summary.failedEntityCount,1);
    assert.ok(r.failedEntities[0].missingAttributes.includes("设备型号"));
    assert.ok(r.diagnostics.some(d => d.code === "fam-incomplete"));
    assert.ok(r.scopeCoverage.some(s => s.readStatus === "failed" || s.parseStatus === "partial"));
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
    ownership:[[sid,"main"]], families:[], pending:[], ifcPaths:[file] };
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
