import schema from '../../../../contracts/validation-report-v1.schema.json';
import { verifyIssueReport } from '../../../../contracts/validation-report-links.mjs';
import { Validator, type Schema } from '@cfworker/json-schema';
import { reportMaxBytes, type ValidationReport } from '../../shared/validationReport.js';

export const reportLimits = {
  bytes: reportMaxBytes,
  depth: 64,
  // Entity reports have many small evidence lists, still bounded by total items and file bytes.
  arrays: 1_048_576,
  arrayItems: 200_000,
  totalItems: 2_097_152,
};
export type ReportLimits = typeof reportLimits;
const validator = new Validator(schema as unknown as Schema, '7', true);

function checkBudget(text: string, limits: ReportLimits) {
  const frames: Array<{ array: boolean; next: boolean; count: number }> = [];
  let quoted = false,
    arrays = 0,
    elements = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (quoted) {
      if (c === 92) i++;
      else if (c === 34) quoted = false;
      continue;
    }
    if (c === 32 || c === 10 || c === 13 || c === 9 || c === 58) continue;
    const frame = frames[frames.length - 1];
    if (c === 93 || c === 125) {
      frames.pop();
      continue;
    }
    if (c === 44) {
      if (frame) frame.next = true;
      continue;
    }
    if (frame?.array && frame.next) {
      frame.next = false;
      frame.count++;
      elements++;
      if (frame.count > limits.arrayItems || elements > limits.totalItems)
        throw Error('报告数组元素超过导入限额');
    }
    if (c === 34) {
      quoted = true;
      continue;
    }
    if (c !== 91 && c !== 123) continue;
    if (c === 91 && ++arrays > limits.arrays) throw Error('报告数组数量超过导入限额');
    if (frames.length >= limits.depth) throw Error('报告 JSON 嵌套过深');
    frames.push({ array: c === 91, next: true, count: 0 });
  }
}
export function decodeValidationReport(bytes: Uint8Array, limits = reportLimits): ValidationReport {
  if (bytes.byteLength > limits.bytes) throw Error('报告文件超过导入限额');
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  checkBudget(text, limits);
  const value: unknown = JSON.parse(text);
  if (
    !value ||
    typeof value !== 'object' ||
    !('schemaVersion' in value) ||
    value.schemaVersion !== 1
  )
    throw Error('报告版本不兼容，支持 Schema v1');
  // Discard internal annotations before the report reaches the UI or a JSON export.
  if ('componentReview' in value) delete value.componentReview;
  if (
    'summary' in value &&
    value.summary &&
    typeof value.summary === 'object' &&
    'componentCoverage' in value.summary
  )
    delete value.summary.componentCoverage;
  const validation = validator.validate(value);
  if (!validation.valid)
    throw Error(
      '报告结构无效 ' + validation.errors[0]?.instanceLocation + ' ' + validation.errors[0]?.error,
    );
  return verifyIssueReport(value) as ValidationReport;
}
