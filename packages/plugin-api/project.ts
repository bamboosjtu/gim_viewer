export const pluginProjectTypes = [
  "transmission_line",
  "substation",
  "equipment",
  "hybrid",
  "unknown",
] as const;

export type PluginProjectType = (typeof pluginProjectTypes)[number];

/** A local project description supplied by the host, independent of its viewer. */
export interface PluginProjectContext {
  readonly projectId: string;
  readonly sourceSha256: string;
  readonly projectType: PluginProjectType;
  readonly name: string;
  readonly externalProperties: Readonly<Record<string, unknown>>;
}

/** The host assigns a new generation on each open, even for the same source. */
export interface PluginProjectSession {
  readonly project: PluginProjectContext;
  readonly sessionGeneration: number;
}
