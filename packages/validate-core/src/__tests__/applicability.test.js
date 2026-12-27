import test from "node:test";
import assert from "node:assert/strict";
import {evaluatePresence} from "../presence.js";
function run(type,fields){
 const p={context:{discipline:"substation", defaults:{stage:"construction"}},inventoryComplete:true,
  entities:[{discipline:"substation",level:"instance",entityTypeId:type,id:"a",sourceIds:["a"]}],relations:[],locations:[],diagnostics:[],
  scopeCoverage:[{scopeId:"s",carrier:"FAM",readStatus:"complete",parseStatus:"ok",selector:{section:"设计参数"},entityIds:["a"]}],
  attributes:fields.map(([key,raw,entityId="a"],i)=>({entityId,scopeId:"s",locationId:"l"+i,keys:[key],raw}))};
 return evaluatePresence(p);
}
test("DC is local to the battery, mixed supply never waives phase, presence is unchanged",()=>{
 const b=fields=>run("equipment:groupbattery",fields).applicability.rows[0];
 assert.equal(b([["电压等级","DC48V"]]).state,"not-applicable");
 assert.ok(b([["电压等级","DC48V"]]).issueId);
 assert.equal(b([["电压等级","AC220V"]]).state,"applicable");
 for(const f of [[],[["额定电压","48"]],[["制式","DC","other"]],[["电源类型","直流"],["电压等级","AC220V"]]])assert.equal(b(f).state,"pending");
});
test("independent optical evidence and power conductors, no name inference",()=>{
 const c=fields=>run("material:cable",fields).applicability.rows.map(x=>x.state);
 for(const [f,state] of [[[['类别','光缆'],['供电导体','否']],'not-applicable'],[[['类别','电力电缆']],'applicable'],[[['型号','光缆'],['供电导体','否']],'pending'],[[['类别','尾缆'],['用途','PoE'],['供电导体','否']],'pending'],[[['介质','光电复合']],'pending'],[[], 'pending']]){
   assert.deepEqual(c(f),[state,state]);
 }
});

test("value checks are separate from required presence",()=>{
 const r=run("material:plug",[["孔数","5"]]);
 assert.equal(r.valueReview.rows.length,1);
 assert.equal(r.failedEntities[0].issues.some(x=>x.item==="孔数"),false);
 assert.equal(run("material:plug",[["孔数","4"]]).valueReview.rows.length,0);
 assert.equal(run("material:cable",[["载流量","text"],["电压","123 A"]]).valueReview.rows.length,2);
 assert.equal(run("material:cable",[["电压","0.4 kV"]]).valueReview.rows.length,0);
 assert.equal(run("equipment:drytypetransformer",[["低压侧电压","0.4"]]).valueReview.rows[0].raw,"0.4");
 assert.equal(run("equipment:hgis",[["安装尺寸（长×宽×高）","2×3×4 m"]]).valueReview.rows.length,0);
});

test("preserve parsed numbers and evidence even when granularity or limits are uncertain",()=>{
 const review=(type,key,val)=>run(type,[[key,val]]).valueReview;
 for(const n of ["0","-2","2.5","$","5孔"])assert.equal(review("material:plug","孔数",n).rows.length,1);
 assert.equal(review("material:plug","孔数","5孔").rows[0].parsed,5);
 assert.equal(review("material:plug","孔数","  "),undefined);
 for(const n of ["0.1~0.5 kV","<=1 kV","≤1 kV"])assert.match(review("material:cable","电压",n).rows[0].reason,/限值/);
 assert.equal(review("material:cable","电压","0.4 A").rows[0].unit,"A");
});
