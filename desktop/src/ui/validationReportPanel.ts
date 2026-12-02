import { mountIssueWorkspace } from './validationIssueWorkspace.js';
import { createValidationDialog } from './validationReportDialog.js';
import type {
  ValidationReport,
  ReportSource,
  ValidationTarget,
  ReportLocation,
  ValidationOptions,
} from '../shared/validationReport.js';

export interface ReportPanelActions {
  choose: () => void;
  close: () => void;
  run: (options: ValidationOptions) => void;
  cancel: () => void;
  locate: (target: ValidationTarget | undefined, location?: ReportLocation) => void;
}

export function mountValidationPanel(actions: ReportPanelActions) {
  const dialog = createValidationDialog(actions);
  let workspace: ReturnType<typeof mountIssueWorkspace> | undefined;
  return {
    focusStage: dialog.focusStage,
    project: dialog.project,
    busy: dialog.busy,
    dock: dialog.dock,
    expand: dialog.expand,
    show(report: ValidationReport, current: ReportSource | null) {
      dialog.expand();
      for (const node of [
        dialog.metrics,
        dialog.notice,
        dialog.filters,
        dialog.tabs,
        dialog.list,
        dialog.pager,
      ])
        node.replaceChildren();
      dialog.loaded();
      workspace = mountIssueWorkspace(dialog, report, current, actions);
    },
    source(current: ReportSource | null) {
      workspace?.source(current);
    },
    message(text: string) {
      dialog.notice.textContent = text;
    },
    dispose: dialog.dispose,
  };
}
