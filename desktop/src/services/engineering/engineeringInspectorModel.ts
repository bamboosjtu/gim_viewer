import type {
  EngineeringEntity,
  PendingWhole,
  EntityRelationship,
} from '../../engineering/types.js';
import type { SourceRecord } from '../../gim/engineering/sourceEvidence.js';
export interface EngineeringDetailsCursor {
  revision: number;
  offset: number;
}
export interface EngineeringDetailsPage {
  sections: readonly { title: string; rows: readonly [string, string][] }[];
  next?: EngineeringDetailsCursor;
  incomplete?: boolean;
}

export interface InspectorPart {
  sourceId: string;
  parentPartId?: string;
  ownerId: string | null;
  label: string;
  parent: string;
  code: string;
  note: string;
  linked: boolean;
  functional?: boolean;
  discipline?: string;
  phase?: string;
  role?: string;
}

export interface EngineeringInspectorInput {
  materialInfo?: { basis?: string; quantity?: string };
  assemblyParent?: { label: string; sourceId: string };
  logical?: readonly { label: string; open: () => void }[];
  memberInfo?: { role: string; phase?: string; parent?: string; parentId?: string };
  parts?: readonly InspectorPart[];
  title: string;
  entity?: EngineeringEntity;
  pending?: PendingWhole;
  group?: {
    entityCount: number;
    pendingCount: number;
    declarations?: Array<{ title: string; document: string }>;
  };
  sources: readonly SourceRecord[];
  relationships: readonly EntityRelationship[];
  relatedNames: ReadonlyMap<string, string>;
  partial: boolean;
  geometryNote: string;
  onFit(this: void): void;
  onIsolate(this: void): void;
  onRestore(this: void): void;
  onSource(sourceId: string): void;
  onRelatedOwner?: (ownerId: string) => void;
  onOwner?: () => void;
  onDocument?: (path: string) => void;
  onRefine?: (progress: (message: string) => void) => Promise<void>;
  onReleaseFine?: () => void;
  onDetails?: (cursor?: EngineeringDetailsCursor) => Promise<EngineeringDetailsPage>;
}
