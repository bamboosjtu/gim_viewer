import test from "node:test";
import assert from "node:assert/strict";
import {evaluatePresence} from "../presence.js";
import catalog from "../../catalog/v1/entity-coverage.json" with {type:"json"};

function project(raw, stage="construction") {
  const id="equipment:A",type="equipment:oilimmersedtransformer";
  const rules=catalog[type].requirements.filter(r=>r.level==="instance");
  const scopes=[...new Set(rules.map(r=>r.section))].map(section=>({scopeId:section,sourceId:id,carrier:"FAM",
    entityIds:[id],selector:{section},readStatus:"complete",parseStatus:"ok",referencesComplete:true,diagnosticIds:[],referenceIds:[]}));
  return {entities:[{id,entityTypeId:type,sourceIds:[id],discipline:"substation",level:"instance",name:"1号主变",devices:[]}],
    inventoryComplete:true,locations:[],relations:[],scopeCoverage:scopes,representations:[],references:[],diagnostics:[],
    attributes:rules.filter(r=>r.item!=="设备型号" || raw!==undefined).map(r=>({entityId:id,scopeId:r.section,keys:[r.key],
      raw:r.item==="设备型号"?raw:"x",locationId:"loc"})),context:{discipline:"substation",defaults:{stage}}};
}
test("only enabled stage marks check presence, including zero, false and nonnumeric values",()=>{
  for(const v of [0,false,"否","arbitrary"]) assert.equal(evaluatePresence(project(v)).summary.passedEntityCount,1);
  for(const v of [undefined,null,"","  "]) {
    const result=evaluatePresence(project(v));
    assert.deepEqual(result.failedEntities[0].missingAttributes,["设备型号"]);
    assert.equal(result.failedEntities[0].identity.id,"equipment:A");
    assert.equal(result.failedEntities[0].issues[0].sourceRef.row,6);
    assert.equal(evaluatePresence(project(v,"preliminary")).summary.passedEntityCount,1);
  }
});
test("no triggered rule means pass, including an unknown type or an excluded profile", () => {
  const p = project(undefined);
  const [owner] = p.entities;
  p.entities = [null, "equipment:controlcabinet"].map((entityTypeId, i) => ({
    ...owner, id: "other-" + i, entityTypeId,
  }));
  let scans = 0;
  const result = evaluatePresence({
    ...p,
    get attributes() {
      scans++;
      return p.attributes;
    },
  });
  assert.equal(scans, 0);
  assert.equal(result.summary.checkedRuleCount, 0);
  assert.equal(result.summary.unidentifiedEntityCount, 1);
  assert.equal(result.summary.passedEntityCount, 2);
  assert.deepEqual(result.failedEntities, []);
  const excluded = evaluatePresence(project(undefined), {
    scope: { includedItems: [], excludedItems: ["substation.equipment"] },
  });
  assert.equal(excluded.summary.checkedRuleCount, 0);
  assert.equal(excluded.summary.passedEntityCount, 1);
});

test("the same missing field is a violation with full, partial or absent source data", () => {
  const p = project(undefined);
  const full = evaluatePresence(p);
  const [row] = full.failedEntities;
  assert.deepEqual(row.missingAttributes, ["设备型号"]);
  assert.deepEqual(row.failureKinds, ["RULE_VIOLATION"]);
  const scope = p.scopeCoverage.find(s=>s.scopeId==="技术属性");
  scope.parseStatus = "partial";
  scope.readStatus = "failed";
  assert.deepEqual(evaluatePresence(p), full);
  p.scopeCoverage = [];
  const empty = evaluatePresence(p);
  assert.equal(empty.summary.failedEntityCount, 1);
  assert.equal(empty.summary.failedRuleCount, empty.summary.checkedRuleCount);
  assert.deepEqual(empty.failedEntities[0].failureKinds, ["RULE_VIOLATION"]);
});

test("a valid value still satisfies a rule if another source or the inventory is incomplete", () => {
  const p = project(false);
  const first = p.attributes.find(a => a.keys.includes("设备型号"));
  let reads = 0;
  p.attributes.push({...first, get raw() { reads++; return "duplicate"; }});
  p.inventoryComplete = false;
  p.scopeCoverage[0].parseStatus = "partial";
  p.diagnostics.push({code:"fam-incomplete"});
  const r = evaluatePresence(p);
  assert.equal(reads, 0);
  assert.equal(r.runStatus, "PARTIAL");
  assert.equal(r.summary.passedEntityCount, 1);
  assert.equal(r.summary.issueCount, 0);
  assert.deepEqual(r.diagnostics, p.diagnostics);
});
test("a missing component field remains on that occurrence and keeps its engineering owner",()=>{
  const p=project("x"), owner=p.entities[0];
  const partType="component:operating_mechanism_box";
  const rule=catalog[partType].requirements.find(r=>r.stages.includes("construction"));
  owner.entityTypeId=rule.parentTypeId;
  const part={...owner, id:"occ:2",ownerId:owner.id,parentId:"occ:1",entityTypeId:partType,level:"component",sourceIds:["occ:2"]};
  p.entities.push(part);
  p.relations=[{kind:"component-of",from:part.id,to:owner.id}];
  p.scopeCoverage.push({...p.scopeCoverage[0],entityIds:[part.id],scopeId:"part",selector:{section:rule.section}});
  const result=evaluatePresence(p), row=result.failedEntities[0];
  assert.equal(result.summary.candidateEntityCount,1);
  assert.equal(result.summary.passedEntityCount,0);
  assert.equal(row.identity.id,owner.id);
  assert.ok(row.issues.some(i=>i.subject?.id===part.id && i.item.includes(rule.item.split("／").at(-1))));
  assert.deepEqual(row.missingAttributes,[...new Set(row.issues.map(i=>i.item))]);
  p.entities.reverse();
  assert.equal(evaluatePresence(p).failedEntities[0].identity.id,owner.id);
});

test("presence keeps source locations, stage filters and the issue identity independent of ordering", () => {
  const p = project(undefined);
  const sourceId = p.entities[0].id;
  p.locations = [
    { sourceId, locationId: "property", address: { kind:"ifc", propertyId:5 } },
    { sourceId, locationId: "placement", address: { kind:"ifc", expressId:1 } },
  ];
  p.modelHierarchy = {bySource:new Map([[sourceId, ["group"]]])};
  const row = evaluatePresence(p).failedEntities[0];
  assert.deepEqual(row.identity.locationIds, ["placement"]);
  assert.deepEqual(row.identity.modelGroupIds, ["group"]);
  assert.deepEqual(row.missingAttributes, ["设备型号"]);
  p.attributes.reverse();
  assert.deepEqual(evaluatePresence(p).failedEntities[0], row);
  assert.equal(evaluatePresence(p, { filters:{entityTypes:["line:TOWER"]} }).summary.candidateEntityCount,0);
});

test("presence distinguishes explicit IFC null from zero and accepts a second nonblank source", () => {
  const p = project("unused");
  const field = p.attributes.find(a=>a.keys.includes("设备型号"));
  const scope = p.scopeCoverage.find(s=>s.scopeId===field.scopeId);
  scope.carrier = "IFC";
  scope.selector={capability:"ifc-properties",propertyRole:"technical",applicability:"instance"};
  field.normalizedValue=null;
  assert.deepEqual(evaluatePresence(p).failedEntities[0].missingAttributes,["设备型号"]);
  p.attributes.push({...field,normalizedValue:0});
  assert.equal(evaluatePresence(p).summary.failedEntityCount,0);
  scope.selector.propertyRole="unknown";
  const row = evaluatePresence(p).failedEntities[0];
  assert.deepEqual(row.failureKinds, ["RULE_VIOLATION"]);
  const issue = row.issues.find(i=>i.item==="设备型号");
  assert.deepEqual(issue.evidence, []);
  assert.ok(issue.scopeIds.includes(scope.scopeId));
  scope.selector.propertyRole = "technical";
  scope.selector.applicability = "type";
  assert.ok(evaluatePresence(p).failedEntities[0].missingAttributes.includes("设备型号"));
});

test("unresolved source links explain a missing field without affecting its verdict", () => {
  const p = project(undefined);
  p.references = [
    {referenceId: "missing", status: "missing", rawValue: "missing.fam$"},
    {referenceId: "resolved", status: "resolved", rawValue: "ok.fam"},
    {referenceId: "other", status: "missing", rawValue: "other.mod"},
  ];
  p.scopeCoverage.push({...p.scopeCoverage[0], scopeId:"refs",
    selector:{section:"references"}, referenceIds:p.references.map(r=>r.referenceId)});
  const issue = evaluatePresence(p).failedEntities[0].issues[0];
  assert.equal(issue.failureKind, "RULE_VIOLATION");
  assert.deepEqual(issue.referenceIds, ["missing"]);
  assert.ok(issue.scopeIds.includes("refs"));
});

test("actual coverage separates excluded, unknown, unchecked and evaluated owners",()=>{
 const p=project("ok");
 p.entities.push({id:"other",level:"instance",entityTypeId:null},{id:"generic",level:"instance",entityTypeId:"unused",recognitionStatus:"generic"},{id:"template",level:"template",entityTypeId:null});
 const s=evaluatePresence(p).summary;
 assert.equal(s.checkedEntityCount,1);assert.equal(s.checkedPassedEntityCount,1);
 assert.equal(s.passedEntityCount,3);assert.equal(s.uncheckedEntityCount,2);
 assert.equal(s.uncheckedUnidentifiedCount,1);assert.equal(s.uncheckedNoRuleCount,1);
 assert.equal(s.genericEntityCount,1);assert.equal(s.unidentifiedTemplateCount,1);
 assert.equal(s.ruleCoverageRate,1/3);
 assert.equal(evaluatePresence(p,{filters:{entityTypes:["absent"]}}).summary.ruleCoverageRate,null);
 assert.equal(evaluatePresence(p,{scope:{includedItems:[],excludedItems:[]}}).summary.scopeExcludedCount,3);
});
