// @vitest-environment node
import {expect,it} from 'vitest';
import {pointToSegmentDist, prepareLineMapGeometry, wireLayerKey} from '../lineMapGeometry.js';
import {buildWireSemanticInfo} from '../lineWireSemanticService.js';
import type {LineMapData} from '../../../../gim/lineMapData.js';

it('shares endpoint projections and preserves jumper/split/catenary semantics without a DOM',()=>{
  const point={lat:30,lng:120},wire={startLat:30,startLng:120,endLat:30.01,endLng:120.01,spanMeters:100,groupKind:'inter-point'};
  const data={bbox:{minLat:30,maxLat:30.01,minLng:120,maxLng:120.01},towers:[point],crosses:[{lat:30,lng:120},{lat:null,lng:null}],
    wires:[{...wire,nodeRef:{rawProps:{ISJUMPER:'true',SPLIT:'4'}}},{...wire,nodeRef:{rawProps:{}}}]} as unknown as LineMapData;
  const prepared=prepareLineMapGeometry(data,true);
  expect(prepared.runtimeWires[0].start).toBe(prepared.runtimeTowers[0].point);
  expect(prepared.runtimeCrosses[0].point).toBe(prepared.runtimeTowers[0].point);
  expect(prepared.runtimeCrosses[1].point).toBeNull();
  expect(prepared.runtimeWires[0]).toMatchObject({isJumper:true,split:4,useCatenary:false});
  expect(prepared.runtimeWires[1].useCatenary).toBe(true);
  expect(prepared.invMercY(prepared.mercY(30))).toBeCloseTo(30,10);
  expect(prepareLineMapGeometry(data,false).runtimeWires.every(row=>!row.useCatenary)).toBe(true);
});

it.each([
  [5, 3, 0, 0, 10, 0, 3],
  [-4, 3, 0, 0, 10, 0, 5],
  [14, 3, 0, 0, 10, 0, 5],
  [3, 4, 0, 0, 0, 0, 5],
])('uses the finite segment and handles coincident endpoints', (px, py, x1, y1, x2, y2, distance) => {
  expect(pointToSegmentDist(px, py, x1, y1, x2, y2)).toBe(distance);
});

it.each([
  ['CONDUCTOR', 'conductor'],
  ['GROUNDWIRE', 'groundwire'],
  ['OPGW', 'opgw'],
  ['UNMAPPED', 'unknownWire'],
])('keeps source wire type %s in the proper display layer', (type, layer) => {
  expect(wireLayerKey(type)).toBe(layer);
});

it.each([
  [true, 1, 0, 1, 1],
  [false, 0, 0, 1, 1],
  [false, 1, NaN, 1, 1],
  [false, 1, 1, 1, 1],
  [false, 1, 0, 1, 0],
] as const)('checks renderability for tower count and bounds %#', (valid, count, minLat, maxLat, maxLng) => {
  const data = {
    towers: count ? [{lat:0,lng:0}] : [], wires:[], crosses:[],
    bbox: {minLat,maxLat,minLng:0,maxLng},
  } as unknown as LineMapData;
  expect(prepareLineMapGeometry(data, true).valid).toBe(valid);
});

it.each([
  [' yes ', ' 4 ',true,4],['Y','2x',true,2],['TRUE','-1',true,null],
  ['1','0',true,null],['no','invalid',false,null],['','',false,null],
] as const)('keeps map styling and property values aligned for %s / %s', (jumper, split, isJumper, expected) => {
  const wire = {startLat:30, startLng:120,endLat:30.01,endLng:120.01,spanMeters:100,groupKind:'inter-point',
    nodeRef:{rawProps:{ISJUMPER:jumper,SPLIT:split}}};
  const data = {bbox:{minLat:30,maxLat:30.01,minLng:120,maxLng:120.01},towers:[],crosses:[],wires:[wire]} as unknown as LineMapData;
  const fields = { isJumper, split: expected };
  expect(buildWireSemanticInfo({wire})).toMatchObject(fields);
  expect(prepareLineMapGeometry(data,true).runtimeWires[0]).toMatchObject({...fields,useCatenary:!isJumper});
});
