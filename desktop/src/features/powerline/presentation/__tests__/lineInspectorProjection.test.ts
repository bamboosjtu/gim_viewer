// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { GimGraphNode } from '@gim/powerline-core/gimGraphTypes.js';
import type { BoltModFile, HNumModFile } from '../../../../gim/geometry/ir.js';
import { buildLineNodeBuckets, renderLineModSource, renderLineTowerShapeSource } from '../lineInspectorProjection.js';
import type { LineAttributeIndex } from '@gim/powerline-core/lineAttributeTypes.js';
import type { LineFamPropertyRecord, LineDevPropertyRecord } from '@desktop/database.js';

function node(overrides: Partial<GimGraphNode> = {}): GimGraphNode {
  return {
    path: 'Cbm/tower.cbm',
    name: 'TOWER',
    entityName: 'F4System',
    classifyName: 'TOWER',
    rawProps: { GROUPTYPE: 'TOWER' },
    children: [],
    refs: {
      cbmFiles: [], devFiles: [], famFiles: [], phmFiles: [], modFiles: [],
      stlFiles: [], wireFiles: [], ifcFiles: [], rawRefs: {},
    },
    ...overrides,
  };
}

const hnum: HNumModFile = {
  hNum: 1,
  hRecords: [{ height: 1000, body: 'Body1', leg: 'Leg1' }],
  bodySections: [{
    name: 'Body1',
    hBody: 1000,
    points: [
      { id: 1, x: 0, y: 0, z: 0 },
      { id: 2, x: 1000, y: 0, z: 1000 },
    ],
    rods: [{ kind: 'tube', id1: 1, id2: 2, spec: 'φ100X5', material: 'Q235' }],
    groundPoints: [],
  }],
  hSubLegs: [],
  hLegs: [],
};

it.each([
  ['523', '地下通信线'],
  ['2001', '电缆隧道'],
  ['97531', '未收录'],
])('shows the D.1 label beside raw MOD code %s', (code, label) => {
  const html = renderLineModSource({
    path: 'Mod/cross.mod',
    source: {
      kind: 'line-text-mod',
      format: 'text-point-line',
      modPath: 'Mod/cross.mod',
      records: { code, pointNum: 0, lineNum: 0, points: [], lines: [],space:"geographic",localPoints:[],edges:[],diagnostics:[] },
    },
  });
  expect(html).toContain(code);
  expect(html).toContain('通道地物类型（表 D.1）');
  expect(html).toContain(label);
});

describe('线路塔位来源形状预览', () => {
  it('把 HNum 杆塔骨架放在来源页并提供可读来源按钮', () => {
    const html = renderLineTowerShapeSource(node(), [{
      path: 'Mod/tower-shape.mod',
      source: {
        kind: 'line-text-mod',
        format: 'text-hnum-comma-record',
        modPath: 'Mod/tower-shape.mod',
        records: hnum,
      },
    }]);

    expect(html).toContain('杆塔形状');
    expect(html).toContain('<svg');
    expect(html).toContain('width="280" height="280"');
    expect(html).toContain('viewBox="0 0 280 280"');
    expect(html).toContain('preserveAspectRatio="xMidYMid meet"');
    expect(html).toContain('查看塔型 MOD');
    expect(html).not.toContain('未找到可预览');
  });

  it('跨 Body 重号按各自的 P 画杆件，缺端仍保留有效兄弟杆件', () => {
    const first=hnum.bodySections[0];
    const other={...first,name:'Body2',points:[{id:1,x:1000,y:0,z:0},{id:2,x:0,y:0,z:1000}],rods:[...first.rods,{...first.rods[0],id2:9}]};
    const html=renderLineTowerShapeSource(node(),[{path:'t.mod',source:{kind:'line-text-mod',format:'text-hnum-comma-record',modPath:'t.mod',records:{...hnum,bodySections:[first,other]}}}]);
    expect(html).toMatch(/M14(?:\.0)? 266(?:\.0)?L266(?:\.0)? 14(?:\.0)?M266(?:\.0)? 266(?:\.0)?L14(?:\.0)? 14/);
    expect(html).toContain('1 根杆件因端点/变体异常未绘制');
  });

  it('大规模 HNum 不按文件前缀截断，杆件用单个 Path 且点标记覆盖全高度', () => {
    const points = Array.from({ length: 2001 }, (_, index) => ({
      id: index + 1,
      x: (index % 2 === 0 ? -1 : 1) * (100 + (index % 11)),
      y: 0,
      z: index,
    }));
    const rods = Array.from({ length: 2000 }, (_, index) => ({
      kind: 'tube' as const,
      id1: index + 1,
      id2: index + 2,
      spec: 'φ100X5',
      material: 'Q235',
    }));
    const html = renderLineTowerShapeSource(node(), [{
      path: 'Mod/large-tower.mod',
      source: {
        kind: 'line-text-mod',
        format: 'text-hnum-comma-record',
        modPath: 'Mod/large-tower.mod',
        records: {
          hNum: 1,
          hRecords: [{ height: 2000, body: 'Body1', leg: 'Leg1' }],
          bodySections: [{ name: 'Body1', points, rods, groundPoints: [] }],
          hSubLegs: [],
          hLegs: [],
        },
      },
    }]);

    expect(html).toContain('杆塔形状（局部骨架预览）');
    expect(html).toContain('P 2001（点标记 1800）');
    expect(html).toContain('R 2000');
    expect(html).toContain('<path d="M');
    expect(html).not.toContain('<line ');
  });

  it('非杆塔节点不插入形状预览', () => {
    expect(renderLineTowerShapeSource(node({ classifyName: 'WIRE', rawProps: { GROUPTYPE: 'WIRE' } }), [])).toBe('');
  });
});

function famRecord(source: string, key: string, value: string, display_key: string): LineFamPropertyRecord {
  return {
    source_path: source,
    normalized_path: source,
    file_name_lower: source.split('/').pop()!.toLowerCase(),
    display_key,
    prop_key: key,
    prop_value: value,
    raw_line: `${display_key}=${key}=${value}`,
    sort_order: 0,
  };
}

function devRecord(source: string, key: string, value: string): LineDevPropertyRecord {
  return {
    source_path: source,
    normalized_path: source,
    file_name_lower: source.toLowerCase(),
    prop_key: key,
    prop_value: value,
    raw_line: `${key}=${value}`,
    sort_order: 0,
  };
}

function attrIndex(records: { fam: LineFamPropertyRecord[]; dev?: LineDevPropertyRecord[] }): LineAttributeIndex {
  const famBySourcePath = new Map<string, Map<string, LineFamPropertyRecord[]>>();
  const famByFileNameLower = new Map<string, Map<string, LineFamPropertyRecord[]>>();
  const devBySourcePath = new Map<string, Map<string, LineDevPropertyRecord[]>>();
  const devByFileNameLower = new Map<string, Map<string, LineDevPropertyRecord[]>>();
  for (const record of records.fam) {
    const byKey = famBySourcePath.get(record.source_path) ?? new Map<string, LineFamPropertyRecord[]>();
    byKey.set(record.prop_key, [...(byKey.get(record.prop_key) ?? []), record]);
    famBySourcePath.set(record.source_path, byKey);
    famByFileNameLower.set(record.file_name_lower, byKey);
  }
  for (const record of records.dev ?? []) {
    const byKey = devBySourcePath.get(record.source_path) ?? new Map<string, LineDevPropertyRecord[]>();
    byKey.set(record.prop_key, [...(byKey.get(record.prop_key) ?? []), record]);
    devBySourcePath.set(record.source_path, byKey);
    devByFileNameLower.set(record.file_name_lower, byKey);
  }
  return { famBySourcePath, famByFileNameLower, devBySourcePath, devByFileNameLower };
}

describe('线路属性面板分组', () => {
  it('does not mix properties from another FAM with the same basename', () => {
    const tower = node({
      path: 'Cbm/tower.cbm',
      entityName: 'Tower_Device',
      rawProps:{BASEFAMILY:'Other/type.fam'},
      refs: {
        cbmFiles: [], devFiles: [], famFiles: ['Other/type.fam'], phmFiles: [], modFiles: [],
        stlFiles: [], wireFiles: [], ifcFiles: [], rawRefs: {},
      },
    });
    const attrs = attrIndex({ fam: [
      famRecord('Other/type.fam', 'TYPE', 'referenced-type', '塔型'),
      famRecord('Cbm/type.fam', 'TYPE', 'unreferenced-type', '塔型'),
    ] });
    const { params } = buildLineNodeBuckets(tower, attrs);
    expect(params).toContain('referenced-type');
    expect(params).not.toContain('unreferenced-type');
  });
  it('塔位实例参数包含呼高/转角，关系按四类业务对象分组，引用集中在来源页', () => {
    const tower = node({
      path: 'Cbm/tower.cbm',
      entityName: 'Tower_Device',
      classifyName: '',
      rawProps: { ENTITYNAME: 'Tower_Device', BASEFAMILY:'tower.fam', OBJECTMODELPOINTER:'tower.dev' },
      refs: {
        cbmFiles: [], devFiles: ['tower.dev'], famFiles: ['tower.fam'], phmFiles: [], modFiles: [],
        stlFiles: [], wireFiles: [], ifcFiles: [], rawRefs: {},
      },
    });
    const base = node({
      path: 'Cbm/base.cbm',
      entityName: 'Tower_Device',
      rawProps: { ENTITYNAME: 'Tower_Device' },
      refs: { cbmFiles: [], devFiles: [], famFiles: ['base.fam'], phmFiles: [], modFiles: [], stlFiles: [], wireFiles: [], ifcFiles: [], rawRefs: {} },
    });
    const string = node({
      path: 'Cbm/string.cbm',
      entityName: 'Tower_Device',
      rawProps: { ENTITYNAME: 'Tower_Device' },
      refs: { cbmFiles: [], devFiles: [], famFiles: ['string.fam'], phmFiles: [], modFiles: [], stlFiles: [], wireFiles: [], ifcFiles: [], rawRefs: {} },
    });
    const f4 = node({
      path: 'Cbm/f4.cbm',
      name: 'TOWER',
      entityName: 'F4System',
      classifyName: 'TOWER',
      rawProps: {
        ENTITYNAME: 'F4System', GROUPTYPE: 'TOWER',
        TOWERS: '1', 'TOWERS.NUM': '1', TOWER0: 'tower.cbm',
        'BASES.NUM': '1', BASE0: 'base.cbm', 'STRINGS.NUM': '1', 'STRING0.STRING': 'string.cbm',
        'STRING0.GPOINT': '前导1',
      },
      children: [tower, base, string],
    });
    const attrs = attrIndex({ fam: [
      famRecord('tower.fam', 'NOMINALHEIGHT', '42.000000', '呼高'),
      famRecord('tower.fam', 'TOWERHEIGHT', '57.500000', '杆塔高'),
      famRecord('tower.fam', 'LINEANGLE', '0.000000', '转角'),
    ], dev: [devRecord('tower.dev', 'DEVICETYPE', 'TOWER')] });

    const buckets = buildLineNodeBuckets(f4, attrs);
    expect(buckets.params).toContain('呼高');
    expect(buckets.params).toContain('转角');
    expect(buckets.params).not.toContain('data-prop-ref');
    expect(buckets.relations).toContain('杆塔');
    expect(buckets.relations).toContain('基础');
    expect(buckets.relations).toContain('导线');
    expect(buckets.relations).toContain('导线挂点');
    expect(buckets.relations).not.toContain('data-prop-ref');
    expect(buckets.source).toContain('data-prop-ref');
  });

  it('来源过多时按类型折叠并限制预览，避免工程节点生成超长表格', () => {
    const refs = Array.from({ length: 130 }, (_, index) => `Cbm/source-${index}.cbm`);
    const buckets = buildLineNodeBuckets(node({ refs: {
      cbmFiles: refs, devFiles: [], famFiles: [], phmFiles: [], modFiles: [],
      stlFiles: [], wireFiles: [], ifcFiles: [], rawRefs: {},
    } }), undefined);
    expect(buckets.source).toContain('共 131 个来源');
    expect(buckets.source).toContain('<details');
    expect(buckets.source).toContain('CBM（131）');
    expect(buckets.source).toContain('其余 11 个来源未在此处展开');
  });
});

it('按实际文件类型展示读取失败的线路装配来源', () => {
  const path = 'Phm/part.phm';
  const { params, source } = buildLineNodeBuckets(node(), undefined, [
    { path, source: null, dependencyKind: 'phm', error: '临时读取失败' },
  ]);
  expect(params).toContain('线路 PHM');
  expect(params).toContain('临时读取失败');
  expect(source).toContain(`data-reference-kind="phm" data-reference-path="${path}"`);
  expect(source).not.toContain('查看 MOD');
});

describe('线路螺栓表格', () => {
  it('将多个螺栓渲染为单个表格而不是重复属性分节', () => {
    const bolt: BoltModFile = {
      section: 'Bolt',
      boltNum: 2,
      bolts: [
        { index: 1, spec: 'M64', length: 232, restFields: ['2', 'x'], position: { code: 210, x: 165, y: 165, z: 0 } },
        { index: 2, spec: 'M64', length: 232, restFields: ['2', 'x'], position: { code: 210, x: -165, y: 165, z: 0 } },
      ],
    };
    const html = renderLineModSource({
      path: 'Mod/bolt.mod',
      source: { kind: 'line-text-mod', format: 'text-section-kv-record', modPath: 'Mod/bolt.mod', records: bolt },
    }, { includeSourceLink: false });
    expect((html.match(/props-bolt-table/g) || []).length).toBe(1);
    expect(html).toContain('<th>规格</th>');
    expect(html).toContain('M64');
    expect(html).not.toContain('props-section-title">螺栓 1');
    expect(html).not.toContain('data-prop-ref');
  });
});

it('labels the count of HLeg as common/non-common height records',()=>{const html=renderLineModSource({path:'t.mod',source:{kind:'line-text-mod',format:'text-hnum-comma-record',modPath:'t.mod',records:hnum}});expect(html).toContain('接腿高度记录');expect(html).not.toContain('腿顶坐标');});

it('applies contact parity only within the confirmed attachment role and preserves the original G number',async()=>{
 const {parseLineMod}=await import('@gim/powerline-core');
 const source=parseLineMod('G,0,0,0,1\nG,1,1,1,2','c.mod');
 const show=(stringKind:'分裂线夹'|'耐张串'|'悬垂串')=>renderLineModSource({path:'c.mod',source,placements:[{role:'STRING',stringKind,owner:'a.cbm',route:['d.dev'],matrix:[1,0,0,0,0,1,0,0,0,0,1,0,3,0,0,1]}]});
 expect(show('分裂线夹')).toContain('G 0 · 偶数组');
 expect(show('耐张串')).toContain('G 0 · 跳线挂点');
 expect(show('耐张串')).toContain('G 1 · 导线挂点');
 expect(show('悬垂串')).not.toMatch(/跳线挂点|导线挂点|偶数组/);
});
