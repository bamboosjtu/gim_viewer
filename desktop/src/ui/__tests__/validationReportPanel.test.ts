import issues from '../../../../contracts/validation-report-v2.example.json';
// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import fixture from '../../../../contracts/validation-report-v1.example.json';
import { mountValidationPanel } from '../validationReportPanel.js';
import { decodeValidationReport } from '../../infrastructure/workers/validationReportReader.js';
it('filters all four dimensions, shows independent diagnostics and preserves two IFC candidates', () => {
  const report = decodeValidationReport(new TextEncoder().encode(JSON.stringify(fixture)));
  if(report.schemaVersion!==1) throw Error('Expected legacy report');
  const locate = vi.fn(),
    panel = mountValidationPanel({
      choose: vi.fn(),
      close: vi.fn(),
      run: vi.fn(),
      cancel: vi.fn(),
      locate,
    });
  try {
    panel.show(report, 'example.json', {
      projectId: 1,
      generation: 1,
      sha256: report.input.sha256,
      magic: report.input.magic,
    });
    const chosen = ['substation', 'id/device-07', 'geometry', 'NEEDS_REVIEW'];
    document.querySelectorAll<HTMLSelectElement>('.validation-filters select').forEach((el, i) => {
      el.value = chosen[i];
      el.dispatchEvent(new Event('change'));
    });
    expect(document.querySelectorAll('.validation-results details')).toHaveLength(1);
    expect(document.querySelector('.validation-entity > p')?.textContent).toContain(report.results[1].target.id);
    expect(document.querySelector('.validation-entity h4')?.textContent).toBe('几何粒度');
    const buttons = Array.from(
      document.querySelectorAll<HTMLButtonElement>('.validation-results button'),
    );
    const second = buttons.find((b) => b.textContent?.includes('Model/B/model.ifc'));
    expect(second?.disabled).toBe(false);
    second?.click();
    expect(locate.mock.lastCall?.[1].address.modelId).toBe('ifc_3b6d126470fc10bb');
    panel.source(null);
    expect(
      Array.from(document.querySelectorAll<HTMLButtonElement>('.validation-results button')).every(
        (b) => b.disabled,
      ),
    ).toBe(true);
    document.querySelectorAll<HTMLButtonElement>('#validation-report-panel nav button')[2].click();
    expect(document.querySelectorAll('.validation-results details')).toHaveLength(2);
    document.querySelectorAll<HTMLButtonElement>('#validation-report-panel nav button')[3].click();
    expect(document.querySelectorAll('.validation-results details')).toHaveLength(1);
  } finally {
    panel.dispose();
  }
});

it('keeps the viewport interactive and hides technical IDs until expanded in an issue report',()=>{
 const sourceReport={...issues,modelHierarchy:[{id:'root',label:'主变系统',parentIds:[]},{id:'bank',label:'1号单元',parentIds:['root']}],
  failedEntities:issues.failedEntities.map(e=>({...e,identity:{...e.identity,modelGroupIds:['bank']}}))};
 const report=decodeValidationReport(new TextEncoder().encode(JSON.stringify(sourceReport)));
 const locate=vi.fn(),panel=mountValidationPanel({choose:vi.fn(),close:vi.fn(),run:vi.fn(),cancel:vi.fn(),locate});
 try{
  panel.show(report,'issues.json',{projectId:1,generation:1,sha256:report.input.sha256,magic:report.input.magic});
  const workbench=document.querySelector('#validation-report-panel')!;
  expect(workbench.getAttribute('aria-modal')).toBe('false');
  expect(workbench.querySelector('.issue-entity-choice strong')?.textContent).toBe('1号主变压器');
  expect([...workbench.querySelectorAll('.validation-tree-branch > summary')].map(x=>x.textContent)).toEqual(['主变系统','1号单元']);
  expect(workbench.querySelector('header .validation-config [aria-label="设计阶段"]')).toBeTruthy();
  expect(workbench.querySelector('.issue-model-location')?.textContent).toBe('主变系统 / 1号单元');
  expect(workbench.querySelector('.issue-row small')?.textContent).toBe('属性粒度');
  expect(workbench.querySelector('article details[open]')).toBeNull();
  [...workbench.querySelectorAll('button')].find(b=>b.textContent==='定位模型')?.click();
  expect(locate).toHaveBeenCalledOnce();
  panel.dock();expect(workbench.getAttribute('data-docked')).toBe('true');
 }finally{panel.dispose();}
});

it('lists the missing property names on the entity choice and in its details',()=>{
 const report=decodeValidationReport(new TextEncoder().encode(JSON.stringify({...issues,assessment:'attribute-presence',recognitionVersion:'test',
  summary:{...issues.summary,incompleteEntityCount:0,uncheckedEntityCount:0},
  failedEntities:issues.failedEntities.map(e=>({...e,missingAttributes:[e.issues[0].item]}))})));
 const panel=mountValidationPanel({choose:vi.fn(),close:vi.fn(),run:vi.fn(),cancel:vi.fn(),locate:vi.fn()});
 try{
  panel.show(report,'presence.json',null);
  const item=issues.failedEntities[0].issues[0].item;
  expect(document.querySelector('.issue-entity-choice')?.textContent).toContain(item);
  expect(document.querySelector('.validation-results article')?.textContent).toContain('缺失属性：'+item);
 }finally{panel.dispose();}
});
