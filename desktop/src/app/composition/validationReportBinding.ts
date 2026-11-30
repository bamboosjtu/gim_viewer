import { validationReady, observeValidationReady } from '../../shared/validationReadiness.js';
import { validationInventory } from './validationInventory.js';
import type { AppState } from '../state.js';
import { isTauri } from '@desktop/runtime.js';
import type { ReportFile } from '@desktop/validationReport.js';
import { readValidationReport } from '../../infrastructure/workers/readValidationReport.js';
import {
  canLocateReport,
  reportMaxBytes,
  type ReadableReport,
  type ReportSource,
  type ReportLocation,
  type ValidationResult,
  type ValidationOptions,
} from '../../shared/validationReport.js';
import { mountValidationPanel } from '../../ui/validationReportPanel.js';
import { navigateReportLocation } from './validationReportNavigation.js';

let active: { run(): void; expand(): void } | undefined;
function source(state: AppState): ReportSource | null {
  const magic = state.projectSession.currentSourceMagic;
  if (magic === null) return null;
  return {
    generation: state.projectGeneration,
    magic,
    sha256: state.currentSourceSha256,
    projectId: state.currentProjectId,
  };
}

function validationDiscipline(state: AppState, p: ReportSource | null) {
  return p?.magic === 'GIMPKGT'
    ? '架空线路'
    : p?.magic === 'GIMPKGS'
      ? '变电'
      : (
          { transmission_line: '架空线路', substation: '变电', equipment: '变电' } as Record<
            string,
            string
          >
        )[state.currentProjectType ?? ''];
}

async function executeValidation(
  project: ReportSource,
  options: ValidationOptions,
  signal: AbortSignal,
  inventory: ReturnType<typeof validationInventory>,
) {
  const host = await import('@desktop/validationReport.js');
  signal.throwIfAborted();
  if (project.projectId === null || !project.sha256) throw Error('工程身份尚未就绪');
  const ticket = await host.startValidation(
    project.projectId,
    project.sha256,
    project.magic,
    options.stage,
    inventory,
  );
  let settled = false;
  try {
    for (;;) {
      const result = await host.pollValidation(ticket, signal.aborted);
      if (result.state !== 'running') {
        settled = true;
        if (result.state === 'failed') throw Error(result.message);
        if (result.state === 'cancelled' || signal.aborted)
          throw new DOMException('已取消校验', 'AbortError');
        return;
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 500));
    }
  } finally {
    if (!settled) await host.pollValidation(ticket, true);
  }
}

export function openValidationPanel(state: AppState, runNow = false) {
  if (active) {
    active.expand();
    if (runNow) active.run();
    return;
  }
  let job: AbortController | undefined;
  let candidate: ReportFile | null = null,
    report: ReadableReport | undefined,
    selected = false,
    closed = false;
  let revision = 0,
    reading = new AbortController(),
    stopListen: (() => void) | undefined,
    debounce: ReturnType<typeof setTimeout> | undefined;
  let nav = 0;
  const fail = (error: unknown) => {
    if (!closed) panel.message(error instanceof Error ? error.message : String(error));
  };
  const panel = mountValidationPanel({
    close: dispose,
    run: (options) => {
      void run(options).catch(fail);
    },
    cancel: () => {
      job?.abort();
      panel.message('正在取消校验…');
    },
    choose: () => {
      void choose(true).catch(fail);
    },
    locate: (t, l) => {
      const token = ++nav,
        current = report;
      const guard = () => !closed && token === nav && report === current;
      void locateValidationTarget(state, panel, current, t, l, guard).catch(fail);
    },
  });
  const start = () => {
    void run(panel.options()).catch(fail);
  };
  active = { run: start, expand: panel.expand };
  async function run(options: ValidationOptions) {
    const p = source(state);
    if (job || !p?.sha256 || p.projectId === null || !isTauri()) return;
    if (!validationReady(state)) return panel.message('请等待当前工程加载完成');
    if (!validationDiscipline(state, p)) return panel.message('工程专业未确定');
    const controller = new AbortController();
    job = controller;
    next();
    panel.busy(true);
    panel.message('正在校验当前工程…');
    const revision =
      state.currentProjectType === 'transmission_line'
        ? state.projectSession.lineMap
        : state.engineering.snapshot;
    const stopRevision = observeValidationReady(state, () => {
      const current =
        state.currentProjectType === 'transmission_line'
          ? state.projectSession.lineMap
          : state.engineering.snapshot;
      if (!validationReady(state) || revision !== current) controller.abort();
    });
    const owns = () => !closed && state.projectGeneration === p.generation && job === controller;
    try {
      await executeValidation(p, options, controller.signal, validationInventory(state));
      if (owns() && !controller.signal.aborted) {
        panel.message('正在载入校验报告…');
        await choose(false, true);
      }
    } catch (error) {
      if (owns()) fail(controller.signal.aborted ? '已取消校验' : error);
    } finally {
      stopRevision();
      if (job === controller) {
        job = undefined;
        if (!closed) panel.busy(false);
      }
    }
  }
  function next() {
    reading.abort();
    reading = new AbortController();
    return ++revision;
  }
  function valid(token: number) {
    return !closed && token === revision;
  }
  async function publish(bytes: ArrayBuffer, file: string, id: number) {
    if (!valid(id)) return;
    const value = await readValidationReport(bytes, reading.signal);
    if (!valid(id)) return;
    report = value;
    panel.show(value, file, source(state));
  }
  async function reload() {
    if (!candidate || closed) return;
    const file = candidate,
      id = next(),
      host = await import('@desktop/validationReport.js');
    try {
      const bytes = await host.loadReportBytes(file.ticket);
      await publish(bytes, file.path, id);
      if (
        valid(id) &&
        selected &&
        report &&
        source(state)?.sha256 === report.input.sha256 &&
        source(state)?.magic === report.input.magic
      )
        await host.releaseReport(file.ticket, true);
    } catch (err) {
      if (valid(id))
        panel.message((err instanceof Error ? err.message : String(err)) + ' · ' + file.path);
    }
  }
  async function choose(pick: boolean, generated = false) {
    const id = next(),
      snapshot = source(state);
    if (!isTauri()) {
      if (!pick) return;
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'application/json,.json';
      input.onchange = () => {
        const f = input.files?.[0];
        if (!f) return;
        if (f.size > reportMaxBytes) {
          panel.message('报告超过 ' + reportMaxBytes / (1024 * 1024) + ' MiB');
          return;
        }
        void f
          .arrayBuffer()
          .then((b) => publish(b, f.name, id))
          .catch((e) => {
            if (valid(id)) fail(e);
          });
      };
      input.click();
      return;
    }
    const host = await import('@desktop/validationReport.js');
    if (!valid(id)) return;
    const file = await host.selectReport(
      pick,
      snapshot?.projectId ?? null,
      snapshot?.sha256 ?? null,
      snapshot?.magic ?? null,
      generated,
    );
    if (!valid(id)) return discardReport(host, file);
    if (!file) {
      if (!pick) panel.message('等待本地报告');
      return;
    }
    candidate = file;
    selected = pick || generated;
    await reload();
  }
  function changed() {
    job?.abort();
    next();
    nav++;
    refreshValidationProject(state, panel);
    panel.source(source(state));
    const previous = candidate;
    candidate = null;
    if (previous)
      void import('@desktop/validationReport.js')
        .then((h) => h.releaseReport(previous.ticket))
        .catch(fail);
    void choose(false).catch(fail);
  }
  function dispose() {
    if (closed) return;
    closed = true;
    job?.abort();
    next();
    nav++;
    clearTimeout(debounce);
    stopListen?.();
    window.removeEventListener('pagehide', dispose);
    panel.dispose();
    active = undefined;
    stopIdentity();
    stopReady();
    if (candidate) {
      const t = candidate.ticket;
      void import('@desktop/validationReport.js')
        .then((h) => h.releaseReport(t))
        .catch(() => undefined);
    }
  }
  const stopReady = observeValidationReady(state, () => refreshValidationProject(state, panel));
  const stopIdentity = state.projectSession.observeIdentity(changed);
  refreshValidationProject(state, panel);
  window.addEventListener('pagehide', dispose, { once: true });
  if (runNow) start();
  void (async () => {
    if (isTauri()) {
      const off = await listenReportChanges((ticket) => {
        if (ticket !== candidate?.ticket || closed || job) return;
        clearTimeout(debounce);
        debounce = setTimeout(() => void reload().catch(fail), 100);
      });
      if (closed) return off();
      stopListen = off;
    }
    if (!closed && !job && !report && !selected) await choose(false);
  })().catch(fail);
}

async function discardReport(
  host: typeof import('@desktop/validationReport.js'),
  file: ReportFile | null,
) {
  if (file) await host.releaseReport(file.ticket);
}

function refreshValidationProject(state: AppState, panel: ReturnType<typeof mountValidationPanel>) {
  const p = source(state);
  const discipline = validationDiscipline(state, p);
  panel.project(
    state.projectName,
    isTauri() && !!p?.sha256 && p.projectId !== null && !!discipline && validationReady(state),
  );
}

async function listenReportChanges(changed: (ticket: number) => void) {
  return (await import('@desktop/validationReport.js')).observeReport(changed);
}

async function locateValidationTarget(
  state: AppState,
  panel: ReturnType<typeof mountValidationPanel>,
  report: ReadableReport | undefined,
  target: ValidationResult['target'] | undefined,
  location: ReportLocation | undefined,
  active: () => boolean,
) {
  const current = () => !!report && active() && canLocateReport(report, source(state));
  if (!current()) return;
  const ok = await navigateReportLocation(state, target, location, current);
  if (!current()) return;
  if (ok) panel.dock();
  else panel.message('当前位置尚无唯一的工程表示，仍可查看来源');
}
