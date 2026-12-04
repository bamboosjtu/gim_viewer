import type {
  PluginDatasetSchema,
  PluginInstallationIdentity,
} from "./manifest";
import type { PluginProjectSession } from "./project";

export interface DatasetContext extends PluginProjectSession {
  readonly configRevision: number;
}

/** Host-side context for the adapter to resolve its own installation and binding. */
export interface DatasetRequest extends PluginInstallationIdentity {
  readonly requestId: number;
  readonly datasetId: string;
  readonly inputs: Readonly<Record<string, string>>;
  readonly context: DatasetContext;
}

export interface DatasetRow {
  readonly key: string;
  readonly values: Readonly<Record<string, string | number | null>>;
}

export interface DatasetSnapshot extends DatasetRequest {
  readonly rows: readonly DatasetRow[];
}

export interface PluginDatasetRuntime {
  query(
    request: DatasetRequest,
    signal: AbortSignal,
    reportPagesRead: (pages: number) => void,
  ): Promise<readonly DatasetRow[]>;
  dispose(): void | Promise<void>;
}

const queryErrorCodes = [
  "authentication",
  "busy",
  "permission",
  "network",
  "incomplete",
  "unsupported",
  "failed",
] as const;
export type DatasetErrorCode = (typeof queryErrorCodes)[number];

/** Adapters translate transport errors into UI-safe categories. */
export class DatasetQueryError extends Error {
  readonly code: DatasetErrorCode;

  constructor(code: DatasetErrorCode) {
    const safeCode = queryErrorCodes.includes(code) ? code : "failed";
    super(safeCode);
    this.code = safeCode;
  }
}

export function readDatasetInputs(
  schema: PluginDatasetSchema,
  inputs: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  if (Object.keys(inputs).length !== schema.inputs.length)
    throw new Error("Invalid dataset inputs");
  const result = Object.create(null) as Record<string, string>;
  for (const field of schema.inputs) {
    const value = inputs[field.key];
    if (
      !Object.prototype.hasOwnProperty.call(inputs, field.key) ||
      typeof value !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(value)
    )
      throw new Error("Invalid dataset date");
    const time = Date.parse(value + "T00:00:00Z");
    if (
      !Number.isFinite(time) ||
      new Date(time).toISOString().slice(0, 10) !== value
    ) {
      throw new Error("Invalid dataset date");
    }
    result[field.key] = value;
  }
  return Object.freeze(result);
}

/** Only declared scalar cells may cross the dataset boundary into a UI snapshot. */
export function readDatasetRows(
  schema: PluginDatasetSchema,
  rows: readonly DatasetRow[],
) {
  if (!Array.isArray(rows)) throw new Error("Invalid dataset rows");
  const fields = new Map(
    [...schema.columns, ...schema.details].map((field) => [
      field.key,
      field.type,
    ]),
  );
  const keys = new Set<string>();
  return Object.freeze(
    Array.from(rows, (row: DatasetRow) => {
      if (
        typeof row?.key !== "string" ||
        !row.key.trim() ||
        keys.has(row.key)
      ) {
        throw new Error("Invalid dataset record key");
      }
      keys.add(row.key);
      if (
        !row.values ||
        typeof row.values !== "object" ||
        Array.isArray(row.values)
      ) {
        throw new Error("Invalid dataset cells");
      }
      const values = Object.create(null) as Record<
        string,
        string | number | null
      >;
      for (const [key, value] of Object.entries(row.values)) {
        const type = fields.get(key);
        if (
          !type ||
          (value !== null &&
            (typeof value !== (type === "text" ? "string" : "number") ||
              (type === "number" && !Number.isFinite(value))))
        ) {
          throw new Error("Invalid dataset cell");
        }
        values[key] = value;
      }
      return Object.freeze({ key: row.key, values: Object.freeze(values) });
    }),
  );
}
