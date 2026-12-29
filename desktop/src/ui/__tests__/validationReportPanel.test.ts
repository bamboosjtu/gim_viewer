// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import issues from '../../../../contracts/validation-report-v1.example.json';
import { mountValidationPanel } from '../validationReportPanel.js';
import { decodeValidationReport } from '../../infrastructure/workers/validationReportReader.js';

it('separates component coverage from trial fields, links by source identity and rejects a modified summary',()=>{
 const componentCoverage={total:1,checked:0,unowned:0,untyped:0,noRule:0,hostMismatch:1,blocked:0,excluded:0};
 const fields=['型号','操作机构型式','辅助触点数量（常开）','辅助触点数量（常闭）'].map((key,n)=>({key,row:36+n,state:'missing',locationIds:[]}));
 const row={id:'placed-2',name:'主刀操作机构箱',ownerId:'holder',ownerName:'隔离开关',parentId:'holder',parentTypeId:'equipment:acisolatingswitch',ownerTypeId:'equipment:acisolatingswitch',entityTypeId:'component:operating_mechanism_box',ancestorTypes:[],state:'complete',role:'mainBlade',paths:['unit.fam'],matched:[],skipped:[{ruleId:'one',reason:'owner'}],status:'hostMismatch',reason:'owner',preview:{sheet:'交流隔离开关',fields}};
 const review={stage:'construction',fingerprint:'test',advisory:true,rules:[{id:'one',sheet:'另一宿主',row:1}],trial:{components:1,checked:4,present:0,missing:4,incomplete:0},rows:[row]};
 const input={...issues,summary:{...issues.summary,componentCoverage},componentReview:review};
 const decode=()=>decodeValidationReport(new TextEncoder().encode(JSON.stringify(input)));
 const report=decode();
 review.trial.checked=3;
 expect(decode).toThrow(/试算/);
 review.trial.checked=4;
 row.skipped[0].ruleId='absent';
 expect(decode).toThrow(/规则引用/);
 const locate=vi.fn(),panel=mountValidationPanel({choose:vi.fn(),close:vi.fn(),run:vi.fn(),cancel:vi.fn(),locate});
 try{
   panel.show(report,{projectId:1,generation:1,sha256:report.input.sha256,magic:report.input.magic});
   const view=document.querySelector('#validation-report-panel')!;
   const click=(label:string)=>[...view.querySelectorAll('button')].find(b=>b.textContent===label)!.click();
   click('部件覆盖 1');
   expect(view.textContent).toContain('主刀操作机构箱');
   const filter=view.querySelector<HTMLSelectElement>('[aria-label="筛选部件覆盖状态"]')!;
   filter.value='checked';filter.dispatchEvent(new Event('change'));
   expect(view.textContent).not.toContain('主刀操作机构箱');
   click('机构箱试算 1');expect(view.textContent).toContain('未取到值 4');
   click('定位部件');expect(locate).toHaveBeenCalledWith(expect.objectContaining({id:'placed-2',sourceIds:['placed-2']}));
   panel.source(null);expect([...view.querySelectorAll('button')].find(b=>b.textContent==='定位部件')?.disabled).toBe(true);
   click('属性缺值');expect(view.querySelector('.validation-problems')).not.toBeNull();
 }finally{panel.dispose()}
});

it('keeps historical summary semantics and exposes every finding with model location', () => {
  const e=issues.failedEntities[0], item=e.issues[0].item;
  const fields=[item,'相序'];
  const second={...e.issues[0],issueId:'second-field',item:fields[1]};
  const report=decodeValidationReport(new TextEncoder().encode(JSON.stringify({...issues,assessment:'attribute-presence',
    recognitionVersion:'test',summary:{...issues.summary,issueCount:2,failedRuleCount:2,checkedRuleCount:2},
    failedEntities:[{...e,issues:[...e.issues,second],missingAttributes:fields}]})));
  const locate=vi.fn(),panel=mountValidationPanel({choose:vi.fn(),close:vi.fn(),run:vi.fn(),cancel:vi.fn(),locate});
  try {
    panel.show(report,{projectId:1,generation:1,sha256:report.input.sha256,magic:report.input.magic});
    const view=document.querySelector('#validation-report-panel')!;
    expect([...view.querySelectorAll('.issue-metric span')].map(x=>x.textContent)).toEqual(['未发现属性缺值','问题实体','未识别实例']);
    const row=view.querySelector('.validation-problems tbody tr')!;
    expect(row.querySelector('th')?.textContent).toBe(e.identity.displayName);
    expect([...row.children].map(cell => cell.textContent)).toEqual([
      '1', e.identity.displayTypeName, e.identity.displayName, fields.join('、')+'逐项查看（2）', '定位模型',
    ]);
    expect(view.textContent).not.toMatch(/依据与证据|技术来源|技术诊断|全部维度|无适用检查/);
    row.querySelector('button')?.click();expect(locate).toHaveBeenCalledOnce();
    panel.source(null);
    expect(view.querySelector<HTMLButtonElement>('tbody button')!.disabled).toBe(true);
    panel.dock();expect(view.getAttribute('data-docked')).toBe('true');
  } finally {panel.dispose();}
});

it('orders categories before pagination and locates the selected entity after filtering', () => {
  const report = decodeValidationReport(new TextEncoder().encode(JSON.stringify(issues)));
  const base = report.failedEntities[0];
  function entity(category: string, number: number) {
    const id = category + number;
    return {
      ...base,
      entityKey: id,
      identity: { ...base.identity, id, displayTypeName: category, displayName: number + '号' },
    };
  }
  const entities = [
    entity('开关柜', 10),
    ...Array.from({ length: 50 }, (_, i) => entity('变压器', 50 - i)),
    entity('开关柜', 2),
  ];
  const locate = vi.fn();
  const panel = mountValidationPanel({ choose: vi.fn(), close: vi.fn(), run: vi.fn(), cancel: vi.fn(), locate });
  try {
    panel.show({ ...report, failedEntities: entities }, {
      projectId: 1, generation: 1, sha256: report.input.sha256, magic: report.input.magic,
    });
    const tableRows = () => Array.from(document.querySelectorAll<HTMLTableRowElement>('.validation-problems tbody tr'));
    const labels = (row: HTMLTableRowElement) => Array.from(row.cells).slice(0, 3).map(cell => cell.textContent);
    expect(tableRows()).toHaveLength(50);
    expect(labels(tableRows()[0])).toEqual(['1', '变压器', '1号']);
    expect(labels(tableRows()[49])).toEqual(['50', '变压器', '50号']);
    document.querySelector<HTMLButtonElement>('#validation-report-panel footer button:last-child')!.click();
    expect(tableRows().map(labels)).toEqual([['51', '开关柜', '2号'], ['52', '开关柜', '10号']]);

    const search = document.querySelector<HTMLInputElement>('.validation-filters input')!;
    search.value = '开关柜';
    search.dispatchEvent(new Event('input'));
    expect(tableRows().map(labels)).toEqual([['1', '开关柜', '2号'], ['2', '开关柜', '10号']]);
    tableRows()[0].querySelector('button')!.click();
    expect(locate).toHaveBeenCalledWith(expect.objectContaining({ id: '开关柜2' }));
    expect(entities[0].identity.id).toBe('开关柜10');
  } finally { panel.dispose(); }
});

it('retains two same-name parts and binds their actions to the matching source',async()=>{
 const report=decodeValidationReport(new TextEncoder().encode(JSON.stringify(issues)));
 const e=report.failedEntities[0];
 e.issues=['left','right'].map(id=>({...e.issues[0],issueId:id,subject:{id,name:'同名',level:'component',sourceIds:[id]}}));
 const locate=vi.fn(),panel=mountValidationPanel({choose:vi.fn(),close:vi.fn(),run:vi.fn(),cancel:vi.fn(),locate});
 try{
 panel.show(report,{projectId:1,generation:1,sha256:report.input.sha256,magic:report.input.magic});
 const open=()=>{const d=document.querySelector('tbody details') as HTMLDetailsElement;d.open=true;d.dispatchEvent(new Event('toggle'));return d};
 const d=open();
 expect(d.querySelectorAll('li')).toHaveLength(2);
 d.querySelectorAll('button')[1].click();expect(locate).toHaveBeenCalledWith(expect.objectContaining({id:'right',level:'component'}));
 panel.source(null);expect(open().querySelector('button')!.disabled).toBe(true);
 }finally{panel.dispose()}
});

it('pages advisory values separately from missing attributes, and returns to the original report',()=>{
 const r=decodeValidationReport(new TextEncoder().encode(JSON.stringify(issues)));
 const item={ruleId:'probe',ownerId:'owner',field:'孔数',reason:'范围待核',raw:5,locationId:'source',state:'review' as const,expected:'(0,4]'};
 r.valueReview={checked:51,fingerprint:'v1',advisory:true,rows:Array.from({length:51},(_,i)=>({...item,entityId:'socket-'+i}))};
 r.applicability={fingerprint:'v1',advisory:true,rows:[{...item,entityId:'battery',state:'not-applicable',evidence:[]}]};
 const panel=mountValidationPanel({choose:vi.fn(),close:vi.fn(),run:vi.fn(),cancel:vi.fn(),locate:vi.fn()});
 try{
  panel.show(r,null);
  const view=document.querySelector('#validation-report-panel')!;
  const click=(label:string)=>[...view.querySelectorAll('button')].find(b=>b.textContent===label)!.click();
  click('值型提示 51');
  expect(view.textContent).toContain('孔数 · 值型待核');
  expect(view.textContent).toContain('约定 (0,4]');
  expect(view.textContent).not.toContain('socket-50');
  click('下一页');expect(view.textContent).toContain('socket-50');
  click('条件复核 1');expect(view.textContent).toContain('建议不适用');
  click('属性缺值');expect(view.querySelector('.validation-problems')).not.toBeNull();
 }finally{panel.dispose()}
});
