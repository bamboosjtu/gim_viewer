import { parsePluginManifest, type PluginManifestV1 } from "./manifest";
import { pluginProjectTypes } from "./project";
import {
  DatasetQueryError,
  readDatasetInputs,
  readDatasetRows,
  type DatasetContext,
  type DatasetRequest,
  type DatasetSnapshot,
  type PluginDatasetRuntime,
} from "./dataset";

interface Installation {
  readonly installationId: string;
  readonly manifest: PluginManifestV1;
  readonly createRuntime: () => PluginDatasetRuntime;
  runtime?: PluginDatasetRuntime;
  releasing?: PluginDatasetRuntime;
  stopping?: Promise<void>;
  removing?: boolean;
}

interface ActiveQuery {
  readonly request: DatasetRequest;
  readonly controller: AbortController;
}

/** One visible dataset panel. Native hosts own package trust and persistent settings. */
export class DatasetHost {
  private readonly installations = new Map<string, Installation>();
  private context?: DatasetContext;
  private sequence = 0;
  private pending?: ActiveQuery;
  private result?: DatasetSnapshot;

  get snapshot(): DatasetSnapshot | undefined {
    return this.result;
  }

  /** Register a verified installation, initially disabled. No runtime is started here. */
  register(
    manifest: unknown,
    createRuntime: () => PluginDatasetRuntime,
    installationId: string,
  ): void {
    const parsed = parsePluginManifest(manifest);
    if (
      !installationId.trim() ||
      this.installations.has(parsed.id) ||
      [...this.installations.values()].some(
        (item) => item.installationId === installationId,
      )
    ) {
      throw new Error("Invalid or duplicate plugin installation");
    }
    this.installations.set(parsed.id, {
      manifest: parsed,
      createRuntime,
      installationId,
    });
  }

  private installation(pluginId: string): Installation {
    const slot = this.installations.get(pluginId);
    if (!slot) throw new Error("Plugin is not installed");
    return slot;
  }

  enable(pluginId: string): void {
    const slot = this.installation(pluginId);
    if (slot.releasing || slot.removing) throw new Error("Plugin is stopping");
    slot.runtime ??= slot.createRuntime();
  }

  /** Revoke queries immediately, then await the adapter's resource teardown. */
  async disable(pluginId: string): Promise<void> {
    const slot = this.installation(pluginId);
    const runtime = slot.releasing ?? slot.runtime;
    if (!runtime) return;
    if (!slot.stopping) {
      slot.runtime = undefined;
      slot.releasing = runtime;
      slot.stopping = Promise.resolve()
        .then(() => runtime.dispose())
        .then(() => {
          slot.releasing = undefined;
        })
        .finally(() => {
          slot.stopping = undefined;
        });
      if (
        this.pending?.request.pluginId === pluginId ||
        this.result?.pluginId === pluginId
      )
        this.cancel();
    }
    await slot.stopping;
  }

  async uninstall(pluginId: string): Promise<void> {
    const slot = this.installation(pluginId);
    slot.removing = true;
    await this.disable(pluginId);
    if (this.installations.get(pluginId) === slot)
      this.installations.delete(pluginId);
  }

  setContext(context: DatasetContext | null): void {
    if (
      context &&
      (!context.project.projectId ||
        !/^[a-f0-9]{64}$/i.test(context.project.sourceSha256) ||
        !pluginProjectTypes.includes(context.project.projectType) ||
        !Number.isSafeInteger(context.sessionGeneration) ||
        context.sessionGeneration < 0 ||
        !Number.isSafeInteger(context.configRevision))
    ) {
      throw new Error("Invalid dataset context");
    }
    if (
      context &&
      this.context?.project.projectId === context.project.projectId &&
      this.context.project.sourceSha256 === context.project.sourceSha256 &&
      this.context.project.projectType === context.project.projectType &&
      this.context.project.name === context.project.name &&
      this.context.sessionGeneration === context.sessionGeneration &&
      this.context.configRevision === context.configRevision
    )
      return;
    this.context = context
      ? Object.freeze({
          project: Object.freeze({
            ...context.project,
            externalProperties: Object.freeze({
              ...context.project.externalProperties,
            }),
          }),
          sessionGeneration: context.sessionGeneration,
          configRevision: context.configRevision,
        })
      : undefined;
    this.cancel();
  }

  /** Also called as soon as the visible dataset or date inputs change. */
  cancel(): void {
    const previous = this.pending;
    this.pending = undefined;
    this.result = undefined;
    previous?.controller.abort();
  }

  async query(
    pluginId: string,
    datasetId: string,
    inputs: Readonly<Record<string, string>>,
    onProgress?: (pagesRead: number) => void,
  ): Promise<DatasetSnapshot | undefined> {
    this.cancel();
    const slot = this.installation(pluginId);
    const schema = slot.manifest.datasets.find((item) => item.id === datasetId);
    if (!slot.runtime || !this.context || !schema)
      throw new Error("Dataset unavailable");
    const request = Object.freeze({
      installationId: slot.installationId,
      pluginId,
      datasetId,
      context: this.context,
      requestId: ++this.sequence,
      inputs: readDatasetInputs(schema, inputs),
    });
    const controller = new AbortController();
    const cancelled = new Promise<undefined>((resolve) =>
      controller.signal.addEventListener("abort", () => resolve(undefined), {
        once: true,
      }),
    );
    const active = { request, controller };
    this.pending = active;
    let pagesRead = 0;
    try {
      const work = slot.runtime.query(request, controller.signal, (pages) => {
        if (
          this.pending === active &&
          Number.isSafeInteger(pages) &&
          pages > pagesRead
        ) {
          pagesRead = pages;
          onProgress?.(pagesRead);
        }
      });
      const rows = await Promise.race([work, cancelled]);
      if (this.pending !== active) return undefined;
      if (!rows) throw new Error("Invalid dataset response");
      this.result = Object.freeze({
        ...request,
        rows: readDatasetRows(schema, rows),
      });
      return this.result;
    } catch (error) {
      if (this.pending !== active) return undefined;
      if (error instanceof DatasetQueryError)
        throw new DatasetQueryError(error.code);
      throw new DatasetQueryError("failed");
    } finally {
      if (this.pending === active) this.pending = undefined;
    }
  }
}
