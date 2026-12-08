import type { createSemanticCache } from "../semantic/cache";
import type { DevTemplate } from "./devTemplate";
import type { GeometryLod } from "@gim/gim-sdk/geometry";

type Storage = Pick<
  ReturnType<typeof createSemanticCache>,
  "domains" | "load" | "startWrite"
>;
const cacheBytes = 160 * 1024 * 1024;
const queuedBytes = 32 * 1024 * 1024;

type Write = ReturnType<typeof reserveWrite>;
function reserveWrite(domain: string, template: DevTemplate) {
  let captured!: () => void;
  let finished!: () => void;
  const staged = new Promise<void>((resolve) => {
    captured = resolve;
  });
  const settled = new Promise<void>((resolve) => {
    finished = resolve;
  });
  return {
    domain,
    template: template as DevTemplate | undefined,
    size: template.bytes,
    reservation: bytes(template),
    staged,
    settled,
    captured,
    finished,
  };
}

function bytes(template: DevTemplate) {
  return template.bytes + template.parts.length * 96;
}

/** Give admitted hits priority over the next write. The key-only inventory
 * lets a miss compile even when IndexedDB is committing another value. */
export class DevTemplateCache {
  private readonly inventory;
  private readonly sizes = new Map<string, number>();
  private readonly visitedMedium = new Set<string>();
  private usedBytes = 0;
  private readers = 0;
  private writing?: Write;
  private queued?: Write;

  constructor(
    private storage: Storage,
    private policy: string,
  ) {
    this.inventory = storage.domains('["dev",').catch(() => undefined);
  }

  get retainedBytes() {
    // Conservatively charge both an in-progress snapshot and a queued value.
    return (this.writing?.reservation ?? 0) + (this.queued?.reservation ?? 0);
  }

  async load(domain: string, path: string, lod: GeometryLod) {
    if (lod === 2) return;
    const pending = [this.queued, this.writing].find(
      (write) => write?.domain === domain,
    );
    if (pending) await pending.settled;
    this.readers++;
    try {
      const inventory = await this.inventory;
      if (inventory && !inventory.has(domain)) return;
      const saved = (await this.storage.load(domain, this.policy)) as
        DevTemplate | undefined;
      if (
        saved?.path !== path ||
        saved.lod !== lod ||
        !(saved.meshes instanceof Map) ||
        !Array.isArray(saved.parts)
      ) {
        inventory?.delete(domain);
        return;
      }
      this.record(domain, saved.bytes);
      return saved;
    } finally {
      this.readers--;
      this.pump();
    }
  }

  /** True when a published reply must keep the writer's original buffers. */
  async retainForWrite(domain: string, template: DevTemplate) {
    const { path, lod } = template;
    const store = lod === 0 || (lod === 1 && this.visitedMedium.has(path));
    if (lod === 1) this.visitedMedium.add(path);
    if (
      !store ||
      template.memoryDeferred ||
      template.retryable ||
      (lod !== 0 && template.missing)
    )
      return false;
    while (this.queued) await this.queued.staged;
    if (
      this.usedBytes + (this.writing?.size ?? 0) + template.bytes >
      cacheBytes
    )
      return false;
    const write = reserveWrite(domain, template);
    this.queued = write;
    this.pump();
    if (this.queued === write && write.reservation <= queuedBytes) return true;
    await write.staged;
    return false;
  }

  private record(domain: string, size: number) {
    this.usedBytes += size - (this.sizes.get(domain) ?? 0);
    this.sizes.set(domain, size);
  }

  private pump() {
    if (this.readers || this.writing || !this.queued) return;
    const write = this.queued;
    this.queued = undefined;
    this.writing = write;
    this.write(write).catch(() => {});
  }

  private async write(write: Write) {
    const { domain } = write;
    try {
      const { committed } = await this.storage.startWrite(
        domain,
        this.policy,
        write.template,
      );
      write.template = undefined;
      write.captured();
      if (await committed) {
        this.record(domain, write.size);
        (await this.inventory)?.add(domain);
      }
    } finally {
      write.captured();
      this.writing = undefined;
      write.finished();
      this.pump();
    }
  }
}
