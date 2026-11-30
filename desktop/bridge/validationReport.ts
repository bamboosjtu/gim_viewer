import { listen } from '@tauri-apps/api/event';
import { DESKTOP_COMMANDS } from './contracts.js';
import { invokeTimed } from '../src/infrastructure/native/invokeTimed.js';
export interface ReportFile {
  path: string;
  ticket: number;
}
export const selectReport = (
  pick: boolean,
  projectId: number | null,
  sha256: string | null,
  magic: string | null,
  generated = false,
) =>
  invokeTimed<ReportFile | null>(DESKTOP_COMMANDS.open_validation_report, {
    pick,
    projectId,
    sha256,
    magic,
    generated,
  });
export const loadReportBytes = (ticket: number) =>
  invokeTimed<ArrayBuffer>(DESKTOP_COMMANDS.read_validation_report, { ticket });
export const releaseReport = (ticket: number, remember = false) =>
  invokeTimed<void>(DESKTOP_COMMANDS.finish_validation_report, { ticket, remember });
export const observeReport = (changed: (ticket: number) => void) =>
  listen<number>('validation-report-changed', (event) => changed(event.payload));

export const startValidation = (
  projectId: number,
  sha256: string,
  magic: string,
  scope: string,
  stage?: string,
  model?: string,
) =>
  invokeTimed<number>(DESKTOP_COMMANDS.start_project_validation, {
    projectId,
    sha256,
    magic,
    options: { scope, stage, model },
  });
type ValidationRunStatus =
  { state: 'running' | 'published' | 'cancelled' } | { state: 'failed'; message: string };
export const pollValidation = (ticket: number, cancel = false) =>
  invokeTimed<ValidationRunStatus>(DESKTOP_COMMANDS.poll_project_validation, { ticket, cancel });
