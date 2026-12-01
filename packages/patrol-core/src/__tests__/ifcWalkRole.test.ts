import { expect, it } from 'vitest';
import { ifcWalkRole } from '../ifcWalkRole.js';

it('separates stair treads and rails from pipework and proxy opening markers', () => {
  expect(ifcWalkRole('IFCFLOWSEGMENT', '镀锌钢管')).toBe('decoration');
  expect(ifcWalkRole('IFCPIPESEGMENT', '给水管')).toBe('decoration');
  for (const label of ['门洞', '建筑门框', '柜门']) {
    expect(ifcWalkRole('IFCBUILDINGELEMENTPROXY', label)).toBe('decoration');
  }
  expect(ifcWalkRole('IFCBUILDINGELEMENTPROXY', '双跑U型楼梯')).toBe('stairs');
  expect(ifcWalkRole('IFCBUILDINGELEMENTPROXY', '楼梯扶手')).toBe('solid');
  expect(ifcWalkRole('IFCWALLSTANDARDCASE', '外墙')).toBe('solid');
  expect(ifcWalkRole('IFCDOOR', '钢门')).toBe('solid');
  expect(ifcWalkRole('IFCBUILDINGELEMENTPROXY', '设备基础')).toBe('solid');
});
