import { readDevArtifactBatch } from '@desktop/devLodCache.js';
import {
  encodeSceneTemplate,
  packScene,
  sceneDirectory,
  restoreSceneTemplate,
  type EncodedTemplate,
} from './devSceneCodec.js';
import { DevGlbTemplate, validateDevGlbTemplate } from './devGlbTemplateRuntime.js';
import type { DevLodTemplateStoreOptions } from './devLodTemplateStore.js';
import type { Occurrence, TemplateRow } from './devLodTypes.js';
import { reportBackgroundError } from '../../utils/backgroundErrors.js';

const shards = 16;
const limit = 8 * 1024 * 1024;
type Directory = ReturnType<typeof sceneDirectory>;
type Shard = {
  read: Promise<Directory>;
  writes: Map<string, EncodedTemplate>;
  size: number;
  hit: boolean;
};
type Owner = Pick<
  DevLodTemplateStoreOptions,
  'current' | 'key' | 'session' | 'persistArtifact' | 'diagnostics' | 'memoryPressure'
>;
function slot(dev: string) {
  let h = 0;
  for (const ch of dev.toLowerCase()) h = (Math.imul(h, 31) + ch.charCodeAt(0)) | 0;
  return (h >>> 0) % shards;
}
/** Storage is sharded by template so distant occurrences share a single buffer.
 * Render cells are spatial, independent of this source-key directory. */
export class DevSceneCache {
  private blocks = new Map<number, Shard>();
  private placements?: Map<string, Occurrence['entry'][]>;
  private finished = false;
  constructor(
    private host: Owner,
    private rows: () => Iterable<Occurrence>,
  ) {
    host.diagnostics.sceneCache.enabled = true;
  }
  private entries(dev: string) {
    if (!this.placements) {
      this.placements = new Map();
      for (const { entry } of this.rows()) {
        const k = entry.devPath.toLowerCase();
        let list = this.placements.get(k);
        if (!list) this.placements.set(k, (list = []));
        list.push(entry);
      }
    }
    return this.placements.get(dev.toLowerCase()) ?? [];
  }
  private path(i: number) {
    return 'dev-scene-v1|' + this.host.key('scene/' + i, 0);
  }
  private async load(i: number, block: Shard): Promise<Directory> {
    const stats = this.host.diagnostics.sceneCache;
    try {
      const key = this.path(i);
      const result = await readDevArtifactBatch<{ result: { bytes: Uint8Array } }>(
        'scenes',
        [key],
        this.host.session,
        limit,
      );
      const read = result.get(key);
      if (!this.host.current() || this.finished || read?.status === 'miss') return new Map();
      if (read?.status !== 'hit' || !read.value?.result.bytes) throw Error('scene read');
      const bytes = read.value.result.bytes;
      if (bytes.byteLength > limit) throw Error('scene size');
      const dir = sceneDirectory(bytes);
      block.hit = true;
      stats.readBytes += bytes.length;
      stats.loadedShards++;
      return dir;
    } catch {
      stats.invalid++;
      return new Map();
    }
  }
  async restore(dev: string, key: string): Promise<TemplateRow | undefined> {
    if (this.finished || !this.host.current() || this.host.memoryPressure?.() === 'critical')
      return;
    const i = slot(dev),
      stats = this.host.diagnostics.sceneCache;
    let block = this.blocks.get(i);
    if (!block) {
      block = {
        read: Promise.resolve(new Map() as Directory),
        writes: new Map(),
        size: 0,
        hit: false,
      };
      this.blocks.set(i, block);
      block.read = this.load(i, block);
    }
    const dir = await block.read;
    if (!this.host.current() || this.finished) return;
    const record = dir.get(key);
    if (!record) return;
    dir.delete(key);
    try {
      const data = restoreSceneTemplate(record, this.entries(dev));
      if (!validateDevGlbTemplate(data).shareable) throw Error('invalid template');
      const template = new DevGlbTemplate(dev, data.scene, this.host.session, {
        create: data.create,
        matrices: data.matrices,
      });
      stats.restored++;
      stats.placements += data.matrices.size;
      return {
        template,
        bounds: template.bounds,
        status: data.status,
        diagnostics: data.diagnostics,
        sha: data.sha,
      };
    } catch {
      stats.invalid++;
      return;
    }
  }
  capture(dev: string, key: string, row: TemplateRow) {
    const block = this.blocks.get(slot(dev));
    if (!block || block.hit || this.finished || block.writes.has(key) || !this.host.current())
      return;
    const stats = this.host.diagnostics.sceneCache;
    if (
      row.diagnostics.dependencyFailures?.length ||
      !row.sha ||
      this.host.memoryPressure?.() === 'critical'
    ) {
      stats.skipped++;
      return;
    }
    try {
      const entry = encodeSceneTemplate(key, row, this.entries(dev));
      if (block.size + entry.size > limit - 4096) {
        stats.skipped++;
        return;
      }
      block.writes.set(key, entry);
      block.size += entry.size;
    } catch {
      stats.skipped++;
    }
  }
  finish() {
    if (this.finished) return;
    const stats = this.host.diagnostics.sceneCache;
    // Register every write with the normal bounded writer before it can report settlement.
    for (const [i, block] of this.blocks) {
      if (!block.size || !this.host.current()) continue;
      try {
        const bytes = packScene([...block.writes.values()]);
        stats.encoded += block.writes.size;
        stats.encodedBytes += bytes.length;
        void this.host
          .persistArtifact('scenes', this.path(i), { result: { bytes } })
          .catch(reportBackgroundError);
      } catch {
        stats.invalid++;
      }
    }
    this.close();
  }
  close() {
    this.finished = true;
    this.blocks.clear();
    this.placements = undefined;
  }
}
