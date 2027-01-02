// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { extractEngineeringSourceGraph } from '@gim/gim-sdk/source';
import { assembleEngineeringView } from '../../../services/engineering/engineeringAssembly.js';
import { buildLineGimGraphFromTexts } from '@gim/powerline-core';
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
async function project() {
  const s = new AppState();
  s.projectName = '示例工程';
  s.currentProjectType = 'substation';
  s.activateProject(7, report.input.sha256, report.input.magic);
  const files: Record<string,string> = {'project.cbm':'OBJECTMODELPOINTER=a.dev','a.dev':'TYPE=GIS'};
  const graph = await extractEngineeringSourceGraph({paths:Object.keys(files),readText:async path=>files[path]});
  const view = assembleEngineeringView(report.input.sha256,graph,[],[]);
  Object.assign(s.engineering,view,{status:'ready',treeStatus:'ready'});
  s.projectSession.loaded = true;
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
async function startStage(value: 'preliminary' | 'construction') {
  await vi.dynamicImportSettled();
  const stage = document.querySelector<HTMLSelectElement>('[aria-label="设计阶段"]')!;
  stage.value = value;
  stage.dispatchEvent(new Event('change'));
  const primary = document.querySelector<HTMLButtonElement>('.validation-primary')!;
  expect(stage.value).toBe(value);
  expect(stage.disabled).toBe(false);
  expect(primary.disabled).toBe(false);
  primary.click();
}
afterEach(() => {
  document.querySelector<HTMLButtonElement>('.validation-close')?.click();
  document.body.replaceChildren();
});
it('starts the CLI on request, loads the generated report and reruns with explicit settings', async () => {
  const s = await project();
  openValidationPanel(s, true);
  openValidationPanel(s, true);
  expect(host.startValidation).not.toHaveBeenCalled();
  expect(document.querySelector<HTMLButtonElement>('.validation-primary')!.disabled).toBe(true);
  await startStage('construction');
  await vi.waitFor(() =>
    expect(document.querySelector('.validation-match')?.textContent, document.querySelector('.validation-notice')?.textContent ?? 'notice').toBe('施工图设计 · 不通过 · 已匹配'),
  );
  expect(host.startValidation).toHaveBeenCalledTimes(1);
  expect(host.startValidation).toHaveBeenCalledWith(
    7,
    report.input.sha256,
    report.input.magic,
    'construction',
    expect.objectContaining({entities: s.engineering.snapshot!.entities.map(e=>expect.objectContaining({id:e.id,sourceIds:e.sourceIds}))}),
  );
  expect(document.querySelector('dialog[open] .validation-problems tbody tr')).toBeTruthy();
  await startStage('preliminary');
  await vi.waitFor(() => expect(host.startValidation).toHaveBeenCalledTimes(2));
  expect(host.startValidation.mock.lastCall?.slice(3)).toEqual([
    'preliminary', expect.objectContaining({sha256:report.input.sha256}),
  ]);
});
it('cancels even when native start returns after switching projects and discards late publication', async () => {
  let resolve!: (ticket: number) => void;
  host.startValidation.mockReturnValue(
    new Promise<number>((r) => {
      resolve = r;
    }),
  );
  const s = await project();
  openValidationPanel(s, true);
  await startStage('construction');
  await vi.waitFor(() => expect(host.startValidation).toHaveBeenCalled());
  s.activateProject(8, 'a'.repeat(64), report.input.magic);
  resolve(31);
  await vi.waitFor(() => expect(host.pollValidation).toHaveBeenCalledWith(31, true));
  expect(host.loadReportBytes).not.toHaveBeenCalled();
});
it('opens a report without running and keeps its rows when a later CLI run fails', async () => {
  host.selectReport.mockResolvedValue({ ticket: 1, path: 'old.json' });
  openValidationPanel(await project());
  await vi.waitFor(() =>
    expect(document.querySelector('.validation-problems tbody tr')).toBeTruthy(),
  );
  expect(host.startValidation).not.toHaveBeenCalled();
  host.pollValidation.mockResolvedValue({ state: 'failed', message: '源文件已变化' });
  await startStage('preliminary');
  await vi.waitFor(() =>
    expect(document.querySelector('.validation-notice')?.textContent).toContain('源文件已变化'),
  );
  expect(document.querySelector('.validation-problems tbody tr')).toBeTruthy();
});

it('uses the overhead-line delivery scope for a line archive', async () => {
  const s = await project();
  s.activateProject(9, report.input.sha256, 'GIMPKGT');
  s.currentProjectType='transmission_line';
  s.currentGimGraph=buildLineGimGraphFromTexts([
    {path:"project.cbm",text:"SUBSYSTEM=tower.cbm"},
    {path:"tower.cbm",text:"ENTITYNAME=F4System\nGROUPTYPE=TOWER\nBASE0=base.cbm"},
    {path:"base.cbm",text:"ENTITYNAME=Tower_Device\nBASEFAMILY=base.fam"},
    {path:"base.fam",text:"基础材料=MATERIAL=混凝土"},
  ]);
  s.projectSession.loaded=true;
  openValidationPanel(s, true);
  await startStage('preliminary');
  await vi.waitFor(() =>
    expect(host.startValidation).toHaveBeenCalledWith(
      9,
      report.input.sha256,
      'GIMPKGT',
      'preliminary',
      expect.objectContaining({recognitionVersion:'line-source-v1',sourceGraph:{
        rootPath:'project.cbm', nodes:expect.arrayContaining([
          expect.objectContaining({path:'tower.cbm',children:['base.cbm']}),
          expect.objectContaining({path:'base.cbm',refs:expect.objectContaining({famFiles:['base.fam']})}),
        ]),
      }}),
    ),
  );
  const panel = document.querySelector('#validation-report-panel')!;
  expect(panel.querySelector('header .validation-config [aria-label="设计阶段"]')).toBeTruthy();
  expect(panel.querySelector('.validation-config')?.textContent).not.toMatch(/变电|架空线路/);
});

it('requires both open completion and published recognition before the toolbar can start a run',async()=>{
  const s=await project();
  s.projectSession.loaded=false;
  s.engineering.buildPending=true;
  openValidationPanel(s,true);
  const button=document.querySelector<HTMLButtonElement>('.validation-primary')!;
  expect(button.disabled).toBe(true);
  await vi.waitFor(()=>expect(host.observeReport).toHaveBeenCalledOnce());
  s.projectSession.loaded=true; s.viewerCommands.notify();
  expect(button.disabled).toBe(true);
  s.engineering.buildPending=false; s.notifyEngineeringChanged();
  expect(button.disabled).toBe(true);
  expect(host.startValidation).not.toHaveBeenCalled();
  await startStage('preliminary');
  await vi.waitFor(()=>expect(host.startValidation, document.querySelector('.validation-notice')?.textContent ?? 'notice').toHaveBeenCalledTimes(1));
});
