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

it('shows two totals and each entity’s missing attributes once, with model location', () => {
  const e=issues.failedEntities[0], item=e.issues[0].item;
  const fields=[item,'相序'];
  const second={...e.issues[0],issueId:'second-field',item:fields[1]};
  const report=decodeValidationReport(new TextEncoder().encode(JSON.stringify({...issues,assessment:'attribute-presence',
    recognitionVersion:'test',summary:{...issues.summary,issueCount:2,failedRuleCount:2,checkedRuleCount:2},
    failedEntities:[{...e,issues:[...e.issues,second],missingAttributes:fields}]})));
  const locate=vi.fn(),panel=mountValidationPanel({choose:vi.fn(),close:vi.fn(),run:vi.fn(),cancel:vi.fn(),locate});
  try {
    panel.show(report,'issues.json',{projectId:1,generation:1,sha256:report.input.sha256,magic:report.input.magic});
    const view=document.querySelector('#validation-report-panel')!;
    expect([...view.querySelectorAll('.issue-metric span')].map(x=>x.textContent)).toEqual(['通过实体','问题实体']);
    const row=view.querySelector('.validation-problems tbody tr')!;
    expect(row.querySelector('th')?.textContent).toBe(e.identity.displayName);
    expect(row.querySelector('td')?.textContent).toBe(fields.join('、'));
    expect(view.textContent).not.toMatch(/依据与证据|技术来源|技术诊断|全部维度|无适用检查/);
    row.querySelector('button')?.click();expect(locate).toHaveBeenCalledOnce();
    panel.source(null);
    expect(view.querySelector<HTMLButtonElement>('tbody button')!.disabled).toBe(true);
    panel.dock();expect(view.getAttribute('data-docked')).toBe('true');
  } finally {panel.dispose();}
});

it('marks previous component-counted reports for rerun', () => {
  const report=decodeValidationReport(new TextEncoder().encode(JSON.stringify({...issues,assessment:'attribute-presence',recognitionVersion:'test',
    summary:{...issues.summary,incompleteEntityCount:0,uncheckedEntityCount:0},failedEntities:issues.failedEntities.map(e=>({...e,missingAttributes:[e.issues[0].item]}))})));
  const panel=mountValidationPanel({choose:vi.fn(),close:vi.fn(),run:vi.fn(),cancel:vi.fn(),locate:vi.fn()});
  try {
    panel.show(report,'previous.json',null);
    expect(document.querySelector('.validation-notice')?.textContent).toContain('重新校验当前清册');
    expect(document.querySelectorAll('.issue-metric')).toHaveLength(0);
  } finally {panel.dispose();}
});
