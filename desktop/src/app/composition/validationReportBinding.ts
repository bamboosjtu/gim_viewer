import type { AppState } from '../state.js';
import { isTauri } from '@desktop/runtime.js';
import type { ReportFile } from '@desktop/validationReport.js';
import { readValidationReport } from '../../infrastructure/workers/readValidationReport.js';
import {
  canLocateReport,
  reportMaxBytes,
  type LocalValidationReport,
  type ReportSource,
  type ReportLocation,
  type ValidationResult,
} from '../../shared/validationReport.js';
import { mountValidationPanel } from '../../ui/validationReportPanel.js';
import { navigateReportLocation } from './validationReportNavigation.js';

let active: { dispose(): void } | undefined;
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

export function openValidationPanel(state: AppState) {
  if (active) return;
  let candidate: ReportFile | null = null,
    report: LocalValidationReport | undefined,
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
    choose: () => {
      void choose(true).catch(fail);
    },
    locate: (t, l) => {
      void locate(t, l).catch(fail);
    },
  });
  active = { dispose };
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
      if (valid(id)) fail(err);
    }
  }
  async function choose(pick: boolean) {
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
    );
    if (!valid(id)) {
      if (file) await host.releaseReport(file.ticket);
      return;
    }
    if (!file) {
      if (!pick) panel.message('等待本地报告');
      return;
    }
    candidate = file;
    selected = pick;
    await reload();
  }
  function changed() {
    next();
    nav++;
    panel.source(source(state));
    const previous = candidate;
    candidate = null;
    if (previous)
      void import('@desktop/validationReport.js')
        .then((h) => h.releaseReport(previous.ticket))
        .catch(fail);
    void choose(false).catch(fail);
  }
  async function locate(target: ValidationResult['target'] | undefined, loc?: ReportLocation) {
    if (!report || !canLocateReport(report, source(state))) return;
    const token = ++nav,
      current = report;
    const guard = () =>
      !closed && token === nav && report === current && canLocateReport(current, source(state));
    const ok = await navigateReportLocation(state, target, loc, guard);
    if (guard()) panel.message(ok ? '' : '当前位置尚无唯一的工程表示，仍可查看来源');
  }
  function dispose() {
    closed = true;
    next();
    nav++;
    clearTimeout(debounce);
    stopListen?.();
    panel.dispose();
    active = undefined;
    stopIdentity();
    if (candidate) {
      const t = candidate.ticket;
      void import('@desktop/validationReport.js')
        .then((h) => h.releaseReport(t))
        .catch(() => undefined);
    }
  }
  const stopIdentity = state.projectSession.observeIdentity(changed);
  void (async () => {
    if (isTauri()) {
      const host = await import('@desktop/validationReport.js');
      const off = await host.observeReport((ticket) => {
        if (ticket === candidate?.ticket && !closed) {
          clearTimeout(debounce);
          debounce = setTimeout(() => {
            void reload().catch(fail);
          }, 100);
        }
      });
      if (closed) {
        off();
        return;
      }
      stopListen = off;
    }
    if (!closed) await choose(false);
  })().catch(fail);
}
