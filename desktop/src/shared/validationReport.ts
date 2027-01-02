// Full linked presence reports for large stations can exceed 110 MiB.
export const reportMaxBytes = 160 * 1024 * 1024;
export interface ReportLocation {
  locationId: string;
  sourceId: string;
  path: string;
  carrier: string;
  address: {
    kind: string;
    modelId?: string;
    expressId?: number;
    rootSourceId?: string;
    assemblyPath?: string;
    objectId?: string;
    field?: string;
    line?: number;
    recordOrdinal?: number;
    section?: string;
    [key: string]: unknown;
  };
}
export interface ValidationTarget {
  id: string;
  level: string;
  name?: string;
  sourceIds: string[];
  devices: Array<{ id: string; name?: string; entityTypeId: string; sourcePath?: string }>;
}
export type FailureKind = 'RULE_VIOLATION';
export interface ValidationHierarchyNode {
  id: string;
  label: string;
  parentIds: string[];
}
export interface EntityIssue {
  issueId: string;
  failureKind: FailureKind;
  item: string;
  dimension: string;
  message: string;
  ruleId: string;
  sourceRef: { workbook: string; sheet: string; row: number };
  actual: unknown;
  expected: unknown;
  evidence: Array<{ locationId: string; key?: string; raw?: string; unit?: string }>;
  scopeIds: string[];
}
export interface FailedEntity {
  entityKey: string;
  verdict: 'FAIL';
  missingAttributes: string[];
  identity: {
    id: string;
    displayName: string;
    displayTypeName: string;
    entityTypeId: string | null;
    discipline: string;
    level: string;
    sourceIds: string[];
    locationIds: string[];
    modelGroupIds?: string[];
  };
  relationships: {
    parentEntityKey: string | null;
    parentName: string | null;
    relatedInstances: ValidationTarget['devices'];
  };
  failureKinds: FailureKind[];
  issues: EntityIssue[];
}
export interface ValidationReport {
  schemaVersion: 1;
  runId: string;
  input: { sha256: string; magic: string; path: string };
  addressContract: { version: string; sdkVersion: string };
  ruleSet: { edition: string; version: string; fingerprint: string };
  locations: ReportLocation[];
  scopeCoverage: Array<{
    scopeId: string;
    sourceId: string;
    sourcePath: string;
    selector: { section?: string };
  }>;
  context: {
    defaults?: { stage?: string; modelType?: string };
    deliveryProfile: { id: string } | null;
  };
  reportProfile: 'local-issues';
  runStatus: 'COMPLETE';
  verdict: 'PASS' | 'FAIL';
  modelHierarchy?: ValidationHierarchyNode[];
  failedEntities: FailedEntity[];
  assessment: 'attribute-presence';
  summary: {
    candidateEntityCount: number;
    passedEntityCount: number;
    failedEntityCount: number;
    issueCount: number;
    checkedRuleCount: number;
    failedRuleCount: number;
  };
}

export interface ReportSource {
  generation: number;
  projectId: number | null;
  sha256: string | null;
  magic: string;
}
export function matchReport(report: ValidationReport, source: ReportSource | null) {
  if (!source) return '未打开工程';
  if (!source.sha256 || !source.magic) return '缺少当前工程标识';
  return report.input.sha256 === source.sha256 && report.input.magic === source.magic
    ? '已匹配'
    : '与当前工程不匹配';
}
export function canLocateReport(report: ValidationReport, source: ReportSource | null) {
  return (
    report.addressContract.version === 'gim-address-v1' && matchReport(report, source) === '已匹配'
  );
}

export interface ValidationOptions {
  stage: 'preliminary' | 'construction';
}
