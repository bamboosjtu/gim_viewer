// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import issues from '../../../../contracts/validation-report-v1.example.json';
import { mountValidationPanel } from '../validationReportPanel.js';
import { decodeValidationReport } from '../../infrastructure/workers/validationReportReader.js';

it('discards internal annotations on import and keeps the formal report for export', () => {
  const input = { ...issues, componentReview: { rows: [{ id: 'internal-only' }] },
    summary: { ...issues.summary, componentCoverage: { total: 1 } } };
  const report = decodeValidationReport(new TextEncoder().encode(JSON.stringify(input)));
  expect(report).toEqual(issues);
  expect(JSON.stringify(report)).not.toMatch(/internal-only|componentReview|componentCoverage/);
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
      '1', e.identity.displayTypeName, e.identity.displayName, fields.join('、'), '定位模型',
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

it('shows component findings on the whole without rule search, evidence or part actions', () => {
  const report = decodeValidationReport(new TextEncoder().encode(JSON.stringify(issues)));
  const e = report.failedEntities[0];
  e.missingAttributes = ['高压套管／额定电流'];
  e.issues = ['left','right'].map(id => ({...e.issues[0], issueId:id, ruleId:'internal-rule',
    subject:{id, name:'高压套管', level:'component', sourceIds:[id]}}));
  const locate = vi.fn();
  const panel = mountValidationPanel({choose:vi.fn(),close:vi.fn(),run:vi.fn(),cancel:vi.fn(),locate});
  try {
    panel.show(report, {projectId:1,generation:1,sha256:report.input.sha256,magic:report.input.magic});
    const view = document.querySelector('#validation-report-panel')!;
    expect(view.textContent).not.toMatch(/部件覆盖|机构箱试算|定位部件|查看依据|逐项查看|internal-rule/);
    expect(view.querySelector('details')).toBeNull();
    const search = view.querySelector<HTMLInputElement>('.validation-filters input')!;
    expect(search.placeholder).not.toMatch(/规则|来源/);
    search.value = 'internal-rule';
    search.dispatchEvent(new Event('input'));
    expect(view.querySelector('tbody')).toBeNull();
    search.value = '额定电流';
    search.dispatchEvent(new Event('input'));
    expect(view.querySelectorAll('tbody button')).toHaveLength(1);
    view.querySelector<HTMLButtonElement>('tbody button')!.click();
    expect(locate).toHaveBeenCalledWith(expect.objectContaining({id:e.identity.id,sourceIds:e.identity.sourceIds}));
  } finally { panel.dispose(); }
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
  expect(view.textContent).not.toMatch(/probe|约定|直接对象|所属实例/);
  expect(view.textContent).not.toContain('socket-50');
  expect(view.querySelectorAll('ol li')).toHaveLength(50);
  click('下一页');expect(view.querySelectorAll('ol li')).toHaveLength(1);
  click('条件复核 1');expect(view.textContent).toContain('建议不适用');
  click('属性缺值');expect(view.querySelector('.validation-problems')).not.toBeNull();
 }finally{panel.dispose()}
});
