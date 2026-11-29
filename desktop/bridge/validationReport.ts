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
) =>
  invokeTimed<ReportFile | null>(DESKTOP_COMMANDS.open_validation_report, {
    pick,
    projectId,
    sha256,
    magic,
  });
export const loadReportBytes = (ticket: number) =>
  invokeTimed<ArrayBuffer>(DESKTOP_COMMANDS.read_validation_report, { ticket });
export const releaseReport = (ticket: number, remember = false) =>
  invokeTimed<void>(DESKTOP_COMMANDS.finish_validation_report, { ticket, remember });
export const observeReport = (changed: (ticket: number) => void) =>
  listen<number>('validation-report-changed', (event) => changed(event.payload));
