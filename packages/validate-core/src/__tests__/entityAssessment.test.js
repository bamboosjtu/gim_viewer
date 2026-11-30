import {test} from "node:test";
import assert from "node:assert/strict";
import {EntityAssessment} from "../entityAssessment.js";
test("counts an entity once, skips empty recommendations and retains invalid optional values",()=>{
 const a={id:"a",name:"杆塔",discipline:"line",entityTypeId:"line:TOWER",level:"instance",devices:[],sourceIds:["a"]};
 const b={...a,id:"b"};
 const assessment=new EntityAssessment({entities:[a,b],relations:[],locations:[],scopeCoverage:[],context:{}},null,{entityTypes:[]},true);
 assessment.admit(a);assessment.admit(b);
 const rule={ruleId:"height",dimension:"attribute",check:"float",item:"呼高",requirement:"recommended"};
 const missing={state:"missing",complete:true,scopes:[],evidence:[]};
 assessment.assess(rule,a,{},"APPLICABLE",[missing],{});
 assessment.assess(rule,b,{},"APPLICABLE",[{...missing,state:"found",value:"invalid"}],{});
 assessment.assess({...rule,ruleId:"required",requirement:"required"},b,{},"APPLICABLE",[{...missing,complete:false,state:"unavailable"}],{});
 const r=assessment.finish();
 assert.equal(r.summary.passedEntityCount,1);assert.equal(r.summary.failedEntityCount,1);
 assert.equal(r.runStatus,"PARTIAL");
 assert.deepEqual(r.failedEntities[0].failureKinds,["EVIDENCE_UNAVAILABLE","RULE_VIOLATION"]);
 assert.ok(!("results" in r));
});


test("part and shared template issues roll up to Viewer entities without adding extra verdicts", () => {
  const entity=(id,level)=>({id,level,name:id,discipline:"line",entityTypeId:"line:TOWER",sourceIds:[id],devices:[]});
  const a=entity("tower-A","instance"),b=entity("tower-B","instance"),
    part=entity("fitting","component"),template=entity("shared","template");
  const entities=[a,b,part,template];
  const relations=[
    {kind:"component-of",from:part.id,to:a.id},
    {kind:"instance-of",from:a.id,to:template.id},
    {kind:"instance-of",from:b.id,to:template.id},
  ];
  const assessment=new EntityAssessment({entities,relations,locations:[],scopeCoverage:[],context:{}},null,{entityTypes:[]},true);
  for(const e of entities)assessment.admit(e);
  const issue = {dimension:"geometry",item:"表示缺失"};
  assessment.issue(assessment.admit(part),"RULE_VIOLATION",issue);
  assessment.issue(assessment.admit(template),"RULE_VIOLATION",{...issue,relatedInstances:[{id:a.id}]});
  const report=assessment.finish();
  assert.equal(report.summary.candidateEntityCount,2);
  assert.equal(report.summary.passedEntityCount,1);
  assert.equal(report.summary.failedEntityCount,1);
  assert.equal(report.summary.issueCount,2);
  assert.equal(report.failedEntities[0].identity.id,a.id);
  assert.deepEqual(report.failedEntities[0].issues.map(i=>i.subject.id).sort(),["fitting","shared"]);
});
