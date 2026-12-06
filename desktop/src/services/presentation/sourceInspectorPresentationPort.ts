import type { AppState } from '../../app/state.js';
import type { SourceDocument } from '../../gim/sourceDocument.js';
import type { SourceReference } from '../../gim/engineering/sourceGraph.js';
import type { EngineeringSources } from '../../gim/engineering/buildSources.js';
import { createPortBinding } from '../../shared/portBinding.js';
interface Choice {
  label: string;
  choose(): void;
}
export interface SourceInspectorPresentation {
  error(path: string, error: string, current: () => boolean): void | Promise<void>;
  document(input: {
    path: string;
    doc?: SourceDocument;
    isIfc: boolean;
    rows: [string, string][];
    references: SourceReference[];
    candidates: Choice[];
    candidateCount?: number;
    current: () => boolean;
    onDocument: (path: string) => void;
  }): void | Promise<void>;
  context(input: {
    node: EngineeringSources['spatialNodes'][number];
    parentName?: string;
    childCount: number;
    members: Choice[];
    memberCount?: number;
    current: () => boolean;
    onDocument: () => void;
  }): void | Promise<void>;
}
interface SourceInspectorActions extends SourceInspectorPresentation {
  openDocument(state: AppState, path: string, current: () => boolean): Promise<void>;
  readDevDetails: typeof import('../engineering/engineeringSourceInspector.js').readDevDetails;
}
const binding = createPortBinding<SourceInspectorActions>();
export function bindSourceInspectorPresentation(value: SourceInspectorActions): () => void {
  return binding.bind(value);
}
export function sourceInspectorPresentation(): SourceInspectorActions {
  return binding.require('Source inspector presentation missing');
}
