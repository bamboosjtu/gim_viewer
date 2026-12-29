/** Read-only projections of established semantic facts and source evidence. */
export {
  projectEngineeringNavigation,
  ENGINEERING_NAVIGATION_VERSION,
} from "./navigation.js";
export type {
  EngineeringNavigationData,
  EngineeringSourceNode,
} from "./navigation.js";
export { engineeringQuery, EngineeringQuery } from "./query.js";
export { LogicalAssemblyIndex } from "./logicalAssembly.js";
export type { SemanticTree, SemanticTreeNode } from "./query.js";

export {
  catalogLocation,
  componentDefinition,
  ENGINEERING_CATALOG_VERSION,
  ENGINEERING_CATEGORIES,
  ENGINEERING_CATEGORY_LABELS,
  categoryLabel,
  recognitionCategory,
  classificationReasonLabel,
  MODEL_CATALOG_CATEGORIES,
  directoryDefinition,
  COMPONENT_CATALOG,
  componentLabel,
  catalogPathLabel,
} from "../semantic/catalog/catalogLabels.js";

export {
  projectEngineeringComposition,
  finalizeEngineeringComposition,
  type CompositionGroup,
  type CompositionAssignment,
  type CompositionDeclaration,
  type CompositionNode,
  type EngineeringComposition,
  ENGINEERING_COMPOSITION_VERSION,
  SYSTEM_PURPOSE_CONTENT,
  CATALOG_DISPLAY_CONTENT,
} from "./composition.js";

export {
  supportTitle,
  canonicalBuildingName,
  isRoomBuildingName,
  isStandaloneBuildingName,
  buildingPaths,
  assignEngineeringComposition,
  declaredEngineeringComposition,
  type CompositionContextEvidence,
} from "./compositionTemplate.js";

export {
  inventoryNameTemplate,
  projectInventoryTemplate,
  INVENTORY_TEMPLATE_VERSION,
  INVENTORY_TEMPLATE,
  type InventoryNode,
  type EngineeringInventory,
} from "./inventoryTemplate.js";

export type {
  DeclaredSystemEvidence,
  SystemPurpose,
} from "../semantic/catalog/systemPurpose.js";
export * from "./compositionContexts.js";

export * from "./sourceProjection.js";
