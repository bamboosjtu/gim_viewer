/** The host assigns the installation ID independently of package metadata. */
export interface PluginInstallationIdentity {
  readonly installationId: string;
  readonly pluginId: string;
}

export type PluginCapability =
  "https" | "resources" | "test-connection" | "map-points";

export interface PluginSettingField {
  readonly key: string;
  readonly label: string;
  readonly type: "text" | "secret";
  readonly scope: "installation" | "project";
  readonly required: boolean;
  readonly constraints?: {
    readonly length?: number;
    readonly asciiAlphanumeric?: boolean;
  };
}

export interface PluginDatasetField {
  readonly key: string;
  readonly label: string;
  readonly type: "text" | "number";
}

export interface PluginDatasetSchema {
  readonly id: string;
  readonly label: string;
  readonly inputs: readonly {
    readonly key: string;
    readonly label: string;
    readonly type: "date";
  }[];
  readonly columns: readonly PluginDatasetField[];
  readonly details: readonly PluginDatasetField[];
}

export interface PluginManifestV1 {
  readonly hostApi: 1;
  readonly id: string;
  readonly name: string;
  readonly version: string;
  /** Display name. The native installer establishes publisher trust from the signature. */
  readonly publisher: string;
  readonly entry: string;
  readonly assets: readonly string[];
  readonly capabilities: readonly PluginCapability[];
  /** Exact DNS hostnames allowed through the host's HTTPS broker. */
  readonly domains: readonly string[];
  readonly settings: readonly PluginSettingField[];
  readonly datasets: readonly PluginDatasetSchema[];
}

function invalid(field: string): never {
  throw new Error(`Invalid plugin manifest field: ${field}`);
}

function object(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    invalid(field);
  return value as Record<string, unknown>;
}

function text(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) invalid(field);
  return value;
}

function list<T>(
  value: unknown,
  field: string,
  parse: (item: unknown) => T,
): T[] {
  if (!Array.isArray(value)) invalid(field);
  return value.map(parse);
}

function unique(keys: readonly string[], field: string): void {
  if (new Set(keys).size !== keys.length) invalid(field);
}

function oneOf<const T extends string>(
  value: unknown,
  choices: readonly T[],
  field: string,
): T {
  const match = choices.find((choice) => value === choice);
  return match ?? invalid(field);
}

function identifier(value: unknown, field: string): string {
  const key = text(value, field);
  if (
    !/^[a-zA-Z][a-zA-Z0-9_.-]*$/.test(key) ||
    Object.prototype.hasOwnProperty.call(Object.prototype, key) ||
    key === "prototype"
  ) {
    invalid(field);
  }
  return key;
}

function packagePath(value: unknown, field: string): string {
  const path = text(value, field);
  const segments = path.split("/");
  // Keep identity unambiguous on both Android and case-insensitive Windows filesystems.
  for (const segment of segments) {
    if (
      !segment ||
      segment === "." ||
      segment === ".." ||
      /[\\:<>"|?*\u0000-\u001f]/.test(segment) ||
      /[. ]$/.test(segment) ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(segment)
    )
      invalid(field);
  }
  return path;
}

function domainName(value: unknown): string {
  const domain = text(value, "domains").toLowerCase();
  const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
  if (
    domain.length > 253 ||
    domain.split(".").some((part) => !label.test(part))
  )
    invalid("domains");
  return domain;
}

function constraints(
  value: unknown,
): NonNullable<PluginSettingField["constraints"]> {
  const raw = object(value, "constraints");
  if (
    raw.length !== undefined &&
    (typeof raw.length !== "number" ||
      !Number.isSafeInteger(raw.length) ||
      raw.length < 1)
  ) {
    invalid("constraints.length");
  }
  if (
    raw.asciiAlphanumeric !== undefined &&
    typeof raw.asciiAlphanumeric !== "boolean"
  ) {
    invalid("constraints.asciiAlphanumeric");
  }
  return { length: raw.length, asciiAlphanumeric: raw.asciiAlphanumeric };
}

function settingField(value: unknown): PluginSettingField {
  const raw = object(value, "settings");
  if (typeof raw.required !== "boolean") invalid("settings.required");
  return {
    key: identifier(raw.key, "settings.key"),
    label: text(raw.label, "settings.label"),
    type: oneOf(raw.type, ["text", "secret"], "settings.type"),
    scope: oneOf(raw.scope, ["installation", "project"], "settings.scope"),
    required: raw.required,
    ...(raw.constraints !== undefined && {
      constraints: constraints(raw.constraints),
    }),
  };
}

function datasetField<const T extends string>(
  value: unknown,
  types: readonly T[],
) {
  const raw = object(value, "dataset.field");
  return {
    key: identifier(raw.key, "dataset.field.key"),
    label: text(raw.label, "dataset.field.label"),
    type: oneOf(raw.type, types, "dataset.field.type"),
  };
}

function dataset(value: unknown): PluginDatasetSchema {
  const raw = object(value, "datasets");
  const inputs = list(raw.inputs, "inputs", (field) =>
    datasetField(field, ["date"]),
  );
  const columns = list(raw.columns, "columns", (field) =>
    datasetField(field, ["text", "number"]),
  );
  const details = list(raw.details, "details", (field) =>
    datasetField(field, ["text", "number"]),
  );
  if (!columns.length) invalid("columns");
  for (const fields of [inputs, columns, details])
    unique(
      fields.map((field) => field.key),
      "dataset.field.key",
    );
  const columnTypes = new Map(columns.map((field) => [field.key, field.type]));
  if (
    details.some(
      (field) =>
        columnTypes.has(field.key) && columnTypes.get(field.key) !== field.type,
    )
  ) {
    invalid("dataset.field.type");
  }
  return {
    id: identifier(raw.id, "dataset.id"),
    label: text(raw.label, "dataset.label"),
    inputs,
    columns,
    details,
  };
}

/** Parse a JSON manifest before exposing any of its declarations to the host. */
export function parsePluginManifest(value: unknown): PluginManifestV1 {
  const raw = object(value, "manifest");
  if (raw.hostApi !== 1) invalid("hostApi");
  const entry = packagePath(raw.entry, "entry");
  if (!/\.(c?js)$/.test(entry)) invalid("entry");
  const assets = list(raw.assets, "assets", (item) =>
    packagePath(item, "assets"),
  );
  unique(
    [entry, ...assets].map((path) => path.toLowerCase()),
    "assets",
  );
  const capabilities = list(raw.capabilities, "capabilities", (item) =>
    oneOf(
      item,
      ["https", "resources", "test-connection", "map-points"],
      "capabilities",
    ),
  );
  const domains = list(raw.domains, "domains", domainName);
  unique(capabilities, "capabilities");
  unique(domains, "domains");
  if (domains.length && !capabilities.includes("https")) invalid("domains");
  const settings = list(raw.settings, "settings", settingField);
  const datasets = list(raw.datasets, "datasets", dataset);
  unique(
    settings.map((field) => field.key),
    "settings.key",
  );
  unique(
    datasets.map((schema) => schema.id),
    "dataset.id",
  );
  return {
    hostApi: 1,
    id: identifier(raw.id, "id"),
    name: text(raw.name, "name"),
    version: text(raw.version, "version"),
    publisher: text(raw.publisher, "publisher"),
    entry,
    assets,
    capabilities,
    domains,
    settings,
    datasets,
  };
}

/** Validate an updated field; an already stored secret is omitted from the update. */
export function isPluginSettingValueValid(
  field: PluginSettingField,
  value: string,
): boolean {
  if (value === "") return !field.required;
  const rules = field.constraints;
  if (rules?.length !== undefined && value.length !== rules.length)
    return false;
  return !rules?.asciiAlphanumeric || /^[A-Za-z0-9]+$/.test(value);
}
