import { describe, expect, it } from 'vitest';
import { normalizeIfcColor } from '../ifcObjectFineData.js';
describe('IFC fine colour normalization', () => {
  it('matches the Blender fallback for missing or transparent colours', () => {
    expect(normalizeIfcColor([0, 0, 0, 0])).toEqual([180 / 255, 180 / 255, 178 / 255, 1]);
    expect(normalizeIfcColor([0.8, 0.2, 0.1, 0])).toEqual([0.8, 0.2, 0.1, 1]);
    expect(normalizeIfcColor([0, 0, 0, 1])).toEqual([0, 0, 0, 1]);
  });
});
