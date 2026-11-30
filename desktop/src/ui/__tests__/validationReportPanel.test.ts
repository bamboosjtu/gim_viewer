// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import fixture from '../../../../contracts/validation-report-v1.example.json';
import { mountValidationPanel } from '../validationReportPanel.js';
import { decodeValidationReport } from '../../infrastructure/workers/validationReportReader.js';
it('filters all four dimensions, shows independent diagnostics and preserves two IFC candidates', () => {
  const report = decodeValidationReport(new TextEncoder().encode(JSON.stringify(fixture)));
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
