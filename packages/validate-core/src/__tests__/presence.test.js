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
test("an incomplete source cannot certify absence; unrelated absent values and skipped entities stay separate",()=>{
  const p=project(undefined);
  p.entities.push({...p.entities[0],id:"other",entityTypeId:null});
  p.blockedOwners=new Set(["equipment:A"]);
  let result=evaluatePresence(p);
  assert.equal(result.summary.incompleteEntityCount,1);
  assert.equal(result.summary.uncheckedEntityCount,1);
  assert.equal(result.summary.passedEntityCount,0);
  assert.equal(result.failedEntities.length,0);
  assert.equal(result.diagnostics[0].entityId,"equipment:A");
  p.blockedOwners.clear();
  p.scopeCoverage.find(s=>s.scopeId==="技术属性").parseStatus="partial";
  result=evaluatePresence(p);
  assert.equal(result.summary.failedEntityCount,0);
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
  const row=evaluatePresence(p).failedEntities.find(r=>r.identity.id===part.id);
  assert.ok(row.missingAttributes.includes(rule.item.endsWith("／"+rule.key) ? rule.key : rule.item));
  assert.equal(row.relationships.ownerId,owner.id);
  assert.equal(row.relationships.directParentId,"occ:1");
});
