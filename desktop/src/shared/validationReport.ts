export type ResultStatus = 'PASS' | 'FAIL' | 'NOT_APPLICABLE' | 'NEEDS_REVIEW';
export const reportMaxBytes = 96 * 1024 * 1024;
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
export interface ReportReference {
  referenceId: string;
  fromLocationId: string;
  field: string;
  rawValue: string;
  status: string;
  toLocationIds: string[];
}
export interface ReportDiagnostic {
  diagnosticId: string;
  code: string;
  message: string;
  severity: string;
  scopeIds: string[];
  locationIds: string[];
  referenceIds: string[];
}
export interface ValidationResult {
  resultId: string;
  ruleId: string;
  entityTypeId: string;
  dimension: string;
  item: string;
  status: ResultStatus;
  reason: string;
  target: {
    id: string;
    level: string;
    name?: string;
    sourceIds: string[];
    devices: Array<{ id: string; name?: string; entityTypeId: string; sourcePath?: string }>;
  };
  effectiveContext: { discipline: { value: string } };
  expected: unknown;
  actual: unknown;
  sourceRef: {
    workbook: string;
    sheet: string;
    row: number;
  };
  evidence: Array<{ locationId: string; key?: string; raw?: string; unit?: string }>;
  scopeIds: string[];
  diagnosticIds: string[];
  referenceIds: string[];
}
export interface LocalValidationReport {
  schemaVersion: 1;
  reportProfile: 'local-full';
  runId: string;
  input: { sha256: string; magic: string; path: string };
  addressContract: { version: string; sdkVersion: string };
  ruleSet: { edition: string; version: string; fingerprint: string };
  context: {
    defaults?: { stage?: string; modelType?: string };
    deliveryProfile: { id: string } | null;
  };
  runStatus: 'COMPLETE' | 'PARTIAL';
  summary: { qualityStatus: string; byStatus: Record<ResultStatus, number> };
  coverage: {
    unidentifiedSourceIds: string[];
    unsupportedTypeDimensions: unknown[];
    incompleteScopeIds: string[];
    deferredAttributeRequirements?: Array<{
      entityTypeId: string;
      count: number;
      example: { sheet: string; row: number; reason: string };
    }>;
  };
  results: ValidationResult[];
  diagnostics: ReportDiagnostic[];
  locations: ReportLocation[];
  references: ReportReference[];
}
export type FailureKind =
  | 'IDENTITY_UNRESOLVED'
  | 'RULE_VIOLATION'
  | 'EVIDENCE_UNAVAILABLE'
  | 'SOURCE_AMBIGUOUS'
  | 'APPLICABILITY_UNRESOLVED'
  | 'RULE_COVERAGE_GAP';
export interface ValidationHierarchyNode {
  id: string;
  label: string;
  parentIds: string[];
}
export interface EntityIssue {
  subject?: {
    id: string;
    name: string | null;
    level: string;
    entityTypeId?: string | null;
    sourceIds: string[];
  };
  issueId: string;
  failureKind: FailureKind;
  item: string;
  dimension: string;
  message: string;
  ruleId: string | null;
  sourceRef: ValidationResult['sourceRef'] | null;
  actual: unknown;
  expected: unknown;
  evidence: ValidationResult['evidence'];
  scopeIds: string[];
  referenceIds: string[];
  diagnosticIds: string[];
  relatedInstances?: ValidationResult['target']['devices'];
  requirements?: { row: number; item: string }[];
}
export interface FailedEntity {
  entityKey: string;
  verdict: 'FAIL';
  missingAttributes?: string[];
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
    candidates?: unknown[];
  };
  relationships: {
    parentEntityKey: string | null;
    parentName: string | null;
    relatedInstances: ValidationResult['target']['devices'];
  };
  failureKinds: FailureKind[];
  issues: EntityIssue[];
}
export interface IssueReport extends Pick<
  LocalValidationReport,
  | 'runId'
  | 'input'
  | 'ruleSet'
  | 'addressContract'
  | 'locations'
  | 'references'
  | 'diagnostics'
  | 'context'
> {
  schemaVersion: 2;
  reportProfile: 'local-issues';
  runStatus: 'COMPLETE' | 'PARTIAL' | 'FAILED';
  modelHierarchy?: ValidationHierarchyNode[];
  failedEntities: FailedEntity[];
  assessment?: 'attribute-presence';
  summary: {
    candidateEntityCount: number;
    identifiedEntityCount: number;
    passedEntityCount: number;
    failedEntityCount: number;
    unidentifiedEntityCount: number;
    incompleteEntityCount?: number;
    uncheckedEntityCount?: number;
    issueCount: number;
    checkedRuleCount: number;
    failedRuleCount: number;
  };
}
export type ReadableReport = LocalValidationReport | IssueReport;

export interface ReportSource {
  generation: number;
  projectId: number | null;
  sha256: string | null;
  magic: string;
}
export function matchReport(report: ReadableReport, source: ReportSource | null) {
  if (!source) return '未打开工程';
  if (!source.sha256 || !source.magic) return '身份待确认';
  return report.input.sha256 === source.sha256 && report.input.magic === source.magic
    ? '已匹配'
    : '与当前工程不匹配';
}
export function canLocateReport(report: ReadableReport, source: ReportSource | null) {
  return (
    report.addressContract.version === 'gim-address-v1' && matchReport(report, source) === '已匹配'
  );
}

export interface ValidationOptions {
  stage: 'preliminary' | 'construction';
}
