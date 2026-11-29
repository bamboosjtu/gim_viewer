export interface InspectorIfcProperties {
  attributes: Record<string, unknown>;
  propertySets: readonly unknown[];
  typeProperties?: readonly unknown[];
  materials?: readonly unknown[];
}
