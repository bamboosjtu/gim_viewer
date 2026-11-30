import {expect,it} from 'vitest';
import {Vector3} from 'three';
import {inspectPassage} from '../doorPassage.js';
import type {DoorMotionDescriptor} from '../doorMotion.js';
const door:DoorMotionDescriptor={sourceId:'p',leafRepresentationId:'1',hingePosition:[0,0,0],closedTip:[1,0,0],hingeAxis:[0,0,1],
 radius:1,openAngle:Math.PI/2,closedAngle:0,evidence:['declared']};
it('bridges only a short supported threshold gap and preserves host collisions',()=>{
  const feet=new Vector3(.5,0,0);
  const support=(_:Vector3,to:Vector3)=>Math.abs(to.y)>.12 ? {feet:to,sourceId:to.y<0?'outer':'inner'} : {reason:'无连续落脚面'};
  expect(inspectPassage('p',[door],feet,support).threshold?.supportIds.sort()).toEqual(['inner','outer']);
  expect(inspectPassage('p',[door],feet,(_,to)=>to.y<0?{feet:to,sourceId:'outer'}:{reason:'无连续落脚面'}).threshold).toBeUndefined();
  const wall=(_:Vector3,to:Vector3)=>Math.abs(to.y)>.12 ? {feet:to,sourceId:'floor'} : {reason:'前方受阻',blockerId:'wall'};
  expect(inspectPassage('p',[door],feet,wall)).toMatchObject({status:'blocked',blocker:{blockerId:'wall'}});
});
