import { describe, expect, it } from 'vitest';
import { walkRole } from '../patrolIfcSources.js';
import type { NavigationProduct } from '../../../../viewer/patrol/ifcNavigationSource.js';
const product = (type: string, label: string) => ({ type, label }) as unknown as NavigationProduct;
describe('patrol navigation roles', () => {
  it('drops proxy door frames and openings like the Blender navigation roles', () => {
    expect(walkRole(product('IFCBUILDINGELEMENTPROXY', '门框'))).toBe('decoration');
    expect(walkRole(product('IFCBUILDINGELEMENTPROXY', '门洞'))).toBe('decoration');
    expect(walkRole(product('IFCBUILDINGELEMENTPROXY', '建筑门框'))).toBe('decoration');
    expect(walkRole(product('IFCBUILDINGELEMENTPROXY', '柜门'))).toBe('decoration');
  });
  it('keeps walls, doors and ordinary proxies solid', () => {
    expect(walkRole(product('IFCWALL', '外墙'))).toBe('solid');
    expect(walkRole(product('IFCDOOR', '钢门'))).toBe('solid');
    expect(walkRole(product('IFCBUILDINGELEMENTPROXY', '设备基础'))).toBe('solid');
  });
});
