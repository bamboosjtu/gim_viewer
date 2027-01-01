import { describe, it, expect } from 'vitest';
import {
  isIfcSource,
  isXmlModSource,
  isLineTextModSource,
  isStlSource,
  isNoneSource,
  isCuboid,
  isCylinder,
  isStretchedBody,
  isWeakSchemaPrimitive,
  type GimGeometrySource,
  type XmlModPrimitive,
} from '@gim/gim-primitives/geometry/ir.js';

describe('GimGeometrySource 类型守卫', () => {
  const ifc: GimGeometrySource = {
    kind: 'ifc',
    ifcFile: 'abc.ifc',
    modelId: 'abc',
    ifcGuid: 'GUID',
  };
  const xmlMod: GimGeometrySource = {
    kind: 'xml-mod',
    entities: [],
    modPath: 'MOD/x.mod',
  };
  const lineTextMod: GimGeometrySource = {
    kind: 'line-text-mod',
    format: 'text-hnum-comma-record',
    modPath: 'Mod/y.mod',
    records: { hNum: 0, hRecords: [], bodySections: [], hSubLegs: [], hLegs: [] },
  };
  const stl: GimGeometrySource = {
    kind: 'stl',
    stlPath: 'PHM/z.stl',
    format: 'binary',
    triangleCount: 100,
  };
  const none: GimGeometrySource = {
    kind: 'none',
    reason: 'phm-no-solidmodel',
  };

  it('isIfcSource 正确识别 ifc kind', () => {
    expect(isIfcSource(ifc)).toBe(true);
    expect(isIfcSource(xmlMod)).toBe(false);
    expect(isIfcSource(stl)).toBe(false);
    expect(isIfcSource(none)).toBe(false);
  });

  it('isXmlModSource 正确识别 xml-mod kind', () => {
    expect(isXmlModSource(xmlMod)).toBe(true);
    expect(isXmlModSource(ifc)).toBe(false);
  });

  it('isLineTextModSource 正确识别 line-text-mod kind', () => {
    expect(isLineTextModSource(lineTextMod)).toBe(true);
    expect(isLineTextModSource(xmlMod)).toBe(false);
  });

  it('isStlSource 正确识别 stl kind', () => {
    expect(isStlSource(stl)).toBe(true);
    expect(isStlSource(ifc)).toBe(false);
  });

  it('isNoneSource 正确识别 none kind', () => {
    expect(isNoneSource(none)).toBe(true);
    expect(isNoneSource(ifc)).toBe(false);
  });

  it('5 个 kind 互斥（每个 source 只匹配一个守卫）', () => {
    const all = [ifc, xmlMod, lineTextMod, stl, none];
    for (const s of all) {
      const matches = [
        isIfcSource(s),
        isXmlModSource(s),
        isLineTextModSource(s),
        isStlSource(s),
        isNoneSource(s),
      ].filter(Boolean);
      expect(matches.length).toBe(1);
    }
  });
});

describe('XmlModPrimitive 类型守卫', () => {
  it('isCuboid 正确识别 Cuboid', () => {
    const cuboid: XmlModPrimitive = { type: 'Cuboid', l: 100, w: 50, h: 30 };
    expect(isCuboid(cuboid)).toBe(true);
    expect(isCylinder(cuboid)).toBe(false);
  });

  it('isCylinder 正确识别 Cylinder', () => {
    const cyl: XmlModPrimitive = { type: 'Cylinder', r: 50, h: 200 };
    expect(isCylinder(cyl)).toBe(true);
    expect(isCuboid(cyl)).toBe(false);
  });

  it('isStretchedBody 正确识别 StretchedBody（保留 string 字段）', () => {
    const sb: XmlModPrimitive = {
      type: 'StretchedBody',
      l: 100,
      array: '1,2,3;4,5,6',
      normal: '0,304.8,0',
    };
    expect(isStretchedBody(sb)).toBe(true);
  });

  it('isWeakSchemaPrimitive 正确识别 3 类弱 schema primitive', () => {
    const rfp: XmlModPrimitive = {
      type: 'RectangularFixedPlate',
      raw: { L: '100' },
    };
    const ort: XmlModPrimitive = {
      type: 'OffsetRectangularTable',
      raw: { H: '50' },
    };
    const rr: XmlModPrimitive = {
      type: 'RectangularRing',
      raw: { R: '10' },
    };
    const cyl: XmlModPrimitive = { type: 'Cylinder', r: 50, h: 200 };

    expect(isWeakSchemaPrimitive(rfp)).toBe(true);
    expect(isWeakSchemaPrimitive(ort)).toBe(true);
    expect(isWeakSchemaPrimitive(rr)).toBe(true);
    expect(isWeakSchemaPrimitive(cyl)).toBe(false);
  });
});
