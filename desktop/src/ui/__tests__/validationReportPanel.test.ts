// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import issues from '../../../../contracts/validation-report-v1.example.json';
import { mountValidationPanel } from '../validationReportPanel.js';
import { decodeValidationReport } from '../../infrastructure/workers/validationReportReader.js';

it('rejects imports that can re-export advisory or unverified findings', () => {
  for (const extra of [
    { componentReview: {} },
    { valueReview: {} },
    { applicability: {} },
    { runStatus: 'PARTIAL' },
    { pendingCount: 1 },
  ]) {
    expect(() =>
      decodeValidationReport(new TextEncoder().encode(JSON.stringify({ ...issues, ...extra }))),
    ).toThrow(/结构/);
  }
});

it('lists each confirmed violation with its worksheet and row', () => {
  const e = issues.failedEntities[0],
    item = e.issues[0].item;
  const fields = [item, '生产厂家'];
  const second = {
    ...e.issues[0],
    issueId: 'second-field',
    item: fields[1],
    sourceRef: { ...e.issues[0].sourceRef, row: 7 },
  };
  const report = decodeValidationReport(
    new TextEncoder().encode(
      JSON.stringify({
        ...issues,
        assessment: 'attribute-presence',
        recognitionVersion: 'test',
        summary: { ...issues.summary, issueCount: 2, failedRuleCount: 2, checkedRuleCount: 2 },
        failedEntities: [{ ...e, issues: [...e.issues, second], missingAttributes: fields }],
      }),
    ),
  );
  const locate = vi.fn(),
    panel = mountValidationPanel({
      choose: vi.fn(),
      close: vi.fn(),
      run: vi.fn(),
      cancel: vi.fn(),
      locate,
    });
  try {
    panel.show(report, {
      projectId: 1,
      generation: 1,
      sha256: report.input.sha256,
      magic: report.input.magic,
    });
    const view = document.querySelector('#validation-report-panel')!;
    expect([...view.querySelectorAll('.issue-metric span')].map((x) => x.textContent)).toEqual([
      '通过构件',
      '违规构件',
      '违规项',
    ]);
    const row = view.querySelector('.validation-problems tbody tr')!;
    expect(row.querySelector('th')?.textContent).toBe(e.identity.displayName);
    expect([...row.children].map((cell) => cell.textContent)).toEqual([
      '1',
      e.identity.displayTypeName,
      e.identity.displayName,
      '设备型号（油浸式变压器 第6行）生产厂家（油浸式变压器 第7行）',
      '定位模型',
    ]);
    expect(view.textContent).not.toMatch(/依据与证据|技术来源|技术诊断|全部维度|无适用检查/);
    row.querySelector('button')?.click();
    expect(locate).toHaveBeenCalledOnce();
    panel.source(null);
    expect(view.querySelector<HTMLButtonElement>('tbody button')!.disabled).toBe(true);
    panel.dock();
    expect(view.getAttribute('data-docked')).toBe('true');
  } finally {
    panel.dispose();
  }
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
  const panel = mountValidationPanel({
    choose: vi.fn(),
    close: vi.fn(),
    run: vi.fn(),
    cancel: vi.fn(),
    locate,
  });
  try {
    panel.show(
      { ...report, failedEntities: entities },
      {
        projectId: 1,
        generation: 1,
        sha256: report.input.sha256,
        magic: report.input.magic,
      },
    );
    const tableRows = () =>
      Array.from(document.querySelectorAll<HTMLTableRowElement>('.validation-problems tbody tr'));
    const labels = (row: HTMLTableRowElement) =>
      Array.from(row.cells)
        .slice(0, 3)
        .map((cell) => cell.textContent);
    expect(tableRows()).toHaveLength(50);
    expect(labels(tableRows()[0])).toEqual(['1', '变压器', '1号']);
    expect(labels(tableRows()[49])).toEqual(['50', '变压器', '50号']);
    document
      .querySelector<HTMLButtonElement>('#validation-report-panel footer button:last-child')!
      .click();
    expect(tableRows().map(labels)).toEqual([
      ['51', '开关柜', '2号'],
      ['52', '开关柜', '10号'],
    ]);

    const search = document.querySelector<HTMLInputElement>('.validation-filters input')!;
    search.value = '开关柜';
    search.dispatchEvent(new Event('input'));
    expect(tableRows().map(labels)).toEqual([
      ['1', '开关柜', '2号'],
      ['2', '开关柜', '10号'],
    ]);
    tableRows()[0].querySelector('button')!.click();
    expect(locate).toHaveBeenCalledWith(expect.objectContaining({ id: '开关柜2' }));
    expect(entities[0].identity.id).toBe('开关柜10');
  } finally {
    panel.dispose();
  }
});

it('locates each repeated part separately and displays no review tabs', () => {
  const report = decodeValidationReport(new TextEncoder().encode(JSON.stringify(issues)));
  const original = report.failedEntities[0];
  report.failedEntities = ['left', 'right'].map((id) => ({
    ...original,
    entityKey: id,
    identity: {
      ...original.identity,
      id,
      displayName: '高压套管',
      level: 'component',
      sourceIds: [id],
    },
    relationships: { ...original.relationships, parentName: '1号主变' },
    missingAttributes: ['额定电流'],
    issues: [{ ...original.issues[0], issueId: id, item: '额定电流' }],
  }));
  const locate = vi.fn(),
    panel = mountValidationPanel({
      choose: vi.fn(),
      close: vi.fn(),
      run: vi.fn(),
      cancel: vi.fn(),
      locate,
    });
  try {
    panel.show(report, {
      projectId: 1,
      generation: 1,
      sha256: report.input.sha256,
      magic: report.input.magic,
    });
    const view = document.querySelector('#validation-report-panel')!;
    const actions = view.querySelectorAll<HTMLButtonElement>('tbody button');
    expect(actions).toHaveLength(2);
    actions[1].click();
    expect(locate).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'right', level: 'component', sourceIds: ['right'] }),
    );
    expect(view.textContent).toContain('1号主变');
    expect(view.textContent).not.toMatch(/待确认|待验证|复核|建议|未识别|未执行|值型/);
  } finally {
    panel.dispose();
  }
});

it('shows a single passing conclusion without creating any rows', () => {
  const report = decodeValidationReport(new TextEncoder().encode(JSON.stringify(issues)));
  const panel = mountValidationPanel({
    choose: vi.fn(),
    close: vi.fn(),
    run: vi.fn(),
    cancel: vi.fn(),
    locate: vi.fn(),
  });
  try {
    panel.show(
      {
        ...report,
        verdict: 'PASS',
        failedEntities: [],
        summary: {
          ...report.summary,
          passedEntityCount: 2,
          failedEntityCount: 0,
          issueCount: 0,
          failedRuleCount: 0,
        },
      },
      null,
    );
    const view = document.querySelector('#validation-report-panel')!;
    expect(view.textContent).toContain('通过，未发现违反已启用标准条目的构件');
    expect(view.querySelector('tbody')).toBeNull();
  } finally {
    panel.dispose();
  }
});
