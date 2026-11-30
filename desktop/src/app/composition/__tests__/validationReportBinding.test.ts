// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AppState } from '../../state.js';
import { openValidationPanel } from '../validationReportBinding.js';
import report from '../../../../../contracts/validation-report-v1.example.json';
import { decodeValidationReport } from '../../../infrastructure/workers/validationReportReader.js';
const host = vi.hoisted(() => ({
  startValidation: vi.fn(),
  pollValidation: vi.fn(),
  selectReport: vi.fn(),
  loadReportBytes: vi.fn(),
  releaseReport: vi.fn(),
  observeReport: vi.fn(),
}));
vi.mock('@desktop/validationReport.js', () => host);
vi.mock('@desktop/runtime.js', () => ({ isTauri: () => true }));
vi.mock('../../../infrastructure/workers/readValidationReport.js', () => ({
  readValidationReport: async (b: ArrayBuffer) => decodeValidationReport(new Uint8Array(b)),
}));
function project() {
  const s = new AppState();
  s.projectName = '示例工程';
  s.currentProjectType = 'substation';
  s.activateProject(7, report.input.sha256, report.input.magic);
  return s;
}
beforeEach(() => {
  vi.resetAllMocks();
  host.observeReport.mockResolvedValue(() => {});
  host.releaseReport.mockResolvedValue(undefined);
  host.selectReport.mockImplementation(async (_pick, _id, _sha, _magic, generated) =>
    generated ? { ticket: 8, path: 'result.json' } : null,
  );
  host.loadReportBytes.mockResolvedValue(new TextEncoder().encode(JSON.stringify(report)).buffer);
  host.startValidation.mockResolvedValue(3);
  host.pollValidation.mockResolvedValue({ state: 'published' });
});
afterEach(() => {
  document.querySelector<HTMLButtonElement>('.validation-close')?.click();
  document.body.replaceChildren();
});
it('starts the CLI on request, loads the generated report and reruns with explicit settings', async () => {
  const s = project();
  openValidationPanel(s, true);
  openValidationPanel(s, true);
  await vi.waitFor(() =>
    expect(document.querySelector('.validation-match')?.textContent).toBe('历史报告 · 已匹配'),
  );
  expect(host.startValidation).toHaveBeenCalledTimes(1);
  expect(host.startValidation).toHaveBeenCalledWith(
    7,
    report.input.sha256,
    report.input.magic,
    'preliminary',
  );
  expect(document.querySelector('dialog[open] .validation-results p')).toBeTruthy();
  document.querySelector<HTMLSelectElement>('[aria-label="设计阶段"]')!.value = 'construction';
  expect(document.querySelector('[aria-label="模型类型"]')).toBeNull();
  document.querySelector<HTMLButtonElement>('.validation-primary')!.click();
  await vi.waitFor(() => expect(host.startValidation).toHaveBeenCalledTimes(2));
  expect(host.startValidation.mock.lastCall?.slice(3)).toEqual([
    'construction',
  ]);
});
it('cancels even when native start returns after switching projects and discards late publication', async () => {
  let resolve!: (ticket: number) => void;
  host.startValidation.mockReturnValue(
    new Promise<number>((r) => {
      resolve = r;
    }),
  );
  const s = project();
  openValidationPanel(s, true);
  await vi.waitFor(() => expect(host.startValidation).toHaveBeenCalled());
  s.activateProject(8, 'a'.repeat(64), report.input.magic);
  resolve(31);
  await vi.waitFor(() => expect(host.pollValidation).toHaveBeenCalledWith(31, true));
  expect(host.loadReportBytes).not.toHaveBeenCalled();
});
it('opens a report without running and keeps its rows when a later CLI run fails', async () => {
  host.selectReport.mockResolvedValue({ ticket: 1, path: 'old.json' });
  openValidationPanel(project());
  await vi.waitFor(() =>
    expect(document.querySelector('.validation-results p')).toBeTruthy(),
  );
  expect(host.startValidation).not.toHaveBeenCalled();
  host.pollValidation.mockResolvedValue({ state: 'failed', message: '源文件已变化' });
  document.querySelector<HTMLButtonElement>('.validation-primary')!.click();
  await vi.waitFor(() =>
    expect(document.querySelector('.validation-notice')?.textContent).toContain('源文件已变化'),
  );
  expect(document.querySelector('.validation-results p')).toBeTruthy();
});

it('uses the overhead-line delivery scope for a line archive', async () => {
  const s = project();
  s.activateProject(9, report.input.sha256, 'GIMPKGT');
  openValidationPanel(s, true);
  await vi.waitFor(() =>
    expect(host.startValidation).toHaveBeenCalledWith(
      9,
      report.input.sha256,
      'GIMPKGT',
      'preliminary',
    ),
  );
  const panel = document.querySelector('#validation-report-panel')!;
  expect(panel.querySelector('header .validation-config [aria-label="设计阶段"]')).toBeTruthy();
  expect(panel.querySelector('.validation-config')?.textContent).not.toMatch(/变电|架空线路/);
});
