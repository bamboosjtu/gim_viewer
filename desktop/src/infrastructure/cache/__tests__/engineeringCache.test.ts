import { GimError } from '@gim/contracts-native/errors.js';
// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { ENGINEERING_RECOGNITION_VERSION } from '@gim/gim-sdk/source-adapter';
import { projectEngineeringNavigation } from '@gim/gim-sdk/projection';
import { encodeEngineeringNavigation } from '../engineeringNavigationCache.js';
import { extractEngineeringSourceGraph } from '@gim/gim-sdk/source';
import { buildTestEngineeringSources } from '@tests/sdk-source-fixtures';
import {
  decodeEngineeringArtifact,
  encodeEngineeringArtifact,
  decodeEngineeringEntities,
  decodeEngineeringSources,
  encodeEngineeringEntities,
  encodeEngineeringSources,
  engineeringCacheEntry,
  engineeringSourceCacheMatchesFiles,
} from '../engineeringCacheCodec.js';
import { packEngineeringSource } from '../engineeringSourceCodec.js';
import { markCacheFailure } from '../../../services/engineering/engineeringWorkerCache.js';
import type { EngineeringBuildResult } from '../../workers/engineeringWorkerProtocol.js';
import { INVENTORY_TEMPLATE } from '@gim/gim-sdk/projection';

const id = {
  sourceSha256: 'a'.repeat(64),
  parserVersion: 'parser-contract',
  entries: ['project.cbm', 'unit.dev', 'terminal.dev'],
};
async function fixture(extra: Record<string, string> = {}) {
  const files: Record<string, string> = {
    'project.cbm': 'OBJECTMODELPOINTER=unit.dev',
    'unit.dev': 'SYMBOLNAME=主变压器\nSUBDEVICE0=terminal.dev',
    'terminal.dev': 'SYMBOLNAME=测控柜',
    ...extra,
  };
  const graph = await extractEngineeringSourceGraph({
    paths: Object.keys(files),
    readText: async (p) => files[p],
  });
  return buildTestEngineeringSources(id.sourceSha256, graph, [], []);
}

describe('independent source and entity cache contracts', () => {
  it('restores direct semantic membership parents and whole identity without geometry work', async () => {
    const model = await fixture({
      'unit.dev': 'TYPE=GIS\nSUBDEVICE0=terminal.dev',
      'terminal.dev': 'TYPE=CircuitBreaker',
    });
    const sourceBytes = await encodeEngineeringSources(model.sources, id);
    const sources = await decodeEngineeringSources(sourceBytes.bytes, id);
    const entities = await encodeEngineeringEntities(model.snapshot, sources, id);
    const restored = await decodeEngineeringEntities(entities, sources, id);
    expect(restored).toEqual(model.snapshot);
    expect(restored.entities).toHaveLength(1);
    const member = restored.memberships.find((row) => row.parentPartId)!;
    expect(member.interpretation).toMatchObject({ meaning: 'part', membershipStatus: 'confirmed' });
    expect(member.ownerId).toBe(restored.entities[0].id);
  });
  it.each(['inventory', 'declared system', 'catalog display'])(
    'invalidates navigation alone on a %s policy change under v1',
    async (policy) => {
      const model = await fixture(),
        encoded = await encodeEngineeringSources(model.sources, id),
        sources = await decodeEngineeringSources(encoded.bytes, id);
      const entities = await encodeEngineeringEntities(model.snapshot, sources, id);
      const navigation = await encodeEngineeringNavigation(
        projectEngineeringNavigation(model.sources, model.snapshot),
        model.sources,
        model.snapshot,
        sources.digest,
        id,
      );
      vi.resetModules();
      vi.doMock('@gim/gim-sdk/projection', async () => ({
        ...(await vi.importActual<typeof import('@gim/gim-sdk/projection')>(
          '@gim/gim-sdk/projection',
        )),
        ...(policy === 'inventory'
          ? { INVENTORY_TEMPLATE: { ...INVENTORY_TEMPLATE, members: 'tree' } }
          : policy === 'catalog display'
            ? { CATALOG_DISPLAY_CONTENT: 'changed-catalog-order-or-label' }
            : { SYSTEM_PURPOSE_CONTENT: 'changed-system-dictionary' }),
      }));
      try {
        const next = await import('../engineeringCacheCodec.js'),
          nextNavigation = await import('../engineeringNavigationCache.js');
        expect((await next.decodeEngineeringSources(encoded.bytes, id)).digest).toBe(
          sources.digest,
        );
        expect(await next.decodeEngineeringEntities(entities, sources, id)).toEqual(model.snapshot);
        await expect(
          nextNavigation.decodeEngineeringNavigation(
            navigation,
            model.sources,
            model.snapshot,
            sources.digest,
            id,
          ),
        ).rejects.toThrow('identity / version');
      } finally {
        vi.doUnmock('@gim/gim-sdk/projection');
        vi.resetModules();
      }
    },
  );
  it('keeps gzip bytes compatible when canonical JSON is supplied as a stream', async () => {
    const payload = Array.from({ length: 10000 }, (_, i) => ({ i, text: '原始字段' + i }));
    const plain = new TextEncoder().encode(JSON.stringify(packEngineeringSource(payload)));
    const stream = new ReadableStream<BufferSource>({
      start(controller) {
        controller.enqueue(plain as BufferSource);
        controller.close();
      },
    });
    const legacy = new Uint8Array(
      await new Response(stream.pipeThrough(new CompressionStream('gzip'))).arrayBuffer(),
    );
    const { bytes } = await encodeEngineeringArtifact('entities', payload, id, 'source'),
      length = new DataView(bytes.buffer).getUint32(0, true);
    expect(bytes.subarray(4 + length)).toEqual(legacy);
    expect((await decodeEngineeringArtifact('entities', bytes, id, 'source')).payload).toEqual(
      payload,
    );
  });
  it('preserves the 64 MiB part boundary and rejects corruption without a full plain encoding buffer', async () => {
    const payload = { text: 'x'.repeat(64 * 1024 * 1024 + 4096) };
    const { bytes } = await encodeEngineeringArtifact('entities', payload, id, 'source'),
      length = new DataView(bytes.buffer).getUint32(0, true);
    const header = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + length)));
    expect(header.parts).toHaveLength(2);
    expect(header.parts.reduce((sum: number, size: number) => sum + size, 0)).toBe(
      bytes.length - 4 - length,
    );
    expect((await decodeEngineeringArtifact('entities', bytes, id, 'source')).payload).toEqual(
      payload,
    );
    const broken = bytes.slice();
    broken[broken.length - 1] ^= 1;
    await expect(decodeEngineeringArtifact('entities', broken, id, 'source')).rejects.toThrow();
  }, 30000);
  it('invalidates entities and navigation on recognition policy changes while retaining the source artifact', async () => {
    const model = await fixture(),
      encoded = await encodeEngineeringSources(model.sources, id);
    const sources = await decodeEngineeringSources(encoded.bytes, id),
      entities = await encodeEngineeringEntities(model.snapshot, sources, id);
    const navigation = await encodeEngineeringNavigation(
      projectEngineeringNavigation(model.sources, model.snapshot),
      model.sources,
      model.snapshot,
      sources.digest,
      id,
    );
    expect(model.snapshot.rulesVersion).toBe(ENGINEERING_RECOGNITION_VERSION);
    vi.resetModules();
    vi.doMock('@gim/gim-sdk/source-adapter', async () => ({
      ...(await vi.importActual<typeof import('@gim/gim-sdk/source-adapter')>(
        '@gim/gim-sdk/source-adapter',
      )),
      ENGINEERING_RECOGNITION_VERSION: 'recognition-policy-next',
    }));
    try {
      const next = await import('../engineeringCacheCodec.js'),
        nextNavigation = await import('../engineeringNavigationCache.js');
      expect((await next.decodeEngineeringSources(encoded.bytes, id)).digest).toBe(sources.digest);
      await expect(next.decodeEngineeringEntities(entities, sources, id)).rejects.toThrow(
        'identity / version',
      );
      await expect(
        nextNavigation.decodeEngineeringNavigation(
          navigation,
          model.sources,
          model.snapshot,
          sources.digest,
          id,
        ),
      ).rejects.toThrow('identity / version');
    } finally {
      vi.doUnmock('@gim/gim-sdk/source-adapter');
      vi.resetModules();
    }
  });
  it('round trips sources and membership without relying on a CBM UI tree or geometry', async () => {
    const model = await fixture();
    const encoded = await encodeEngineeringSources(model.sources, id);
    const sources = await decodeEngineeringSources(encoded.bytes, id);
    const entities = await encodeEngineeringEntities(model.snapshot, sources, id);
    expect(sources.sources).toEqual(model.sources);
    expect(await decodeEngineeringEntities(entities, sources, id)).toEqual(model.snapshot);
    expect(engineeringCacheEntry(id, 'entities')).not.toBe(engineeringCacheEntry(id, 'sources'));
  });

  it('does not reject a source cache for unreferenced DEV files outside the semantic graph', async () => {
    const model = await fixture(),
      partial = structuredClone(model.sources);
    partial.graph.documents = partial.graph.documents.filter(
      (document) => document.path !== 'terminal.dev',
    );
    partial.graph.records = partial.graph.records
      .filter((record) => record.source !== 'terminal.dev')
      .map((record) => ({
        ...record,
        sources: record.sources.filter((path) => path !== 'terminal.dev'),
      }));
    partial.graph.references = partial.graph.references.filter(
      (reference) => reference.value !== 'terminal.dev',
    );
    expect(
      engineeringSourceCacheMatchesFiles(partial, ['project.cbm', 'unit.dev', 'terminal.dev']),
    ).toBe(true);
  });

  it('accepts a one-shot iterator only after materializing the delivered inventory once', async () => {
    const model = await fixture();
    expect(
      engineeringSourceCacheMatchesFiles(
        model.sources,
        new Map([
          ['project.cbm', 1],
          ['unit.dev', 1],
          ['terminal.dev', 1],
        ]).keys(),
      ),
    ).toBe(true);
  });

  it('rejects a decoded DEV-only source body when delivered IFC files are present', async () => {
    const model = await fixture();
    const partial = structuredClone(model.sources);
    partial.graph.ifcPaths = ['delivery.ifc'];
    partial.models = [];
    partial.ifcRecords = [];
    expect(engineeringSourceCacheMatchesFiles(partial, ['project.cbm', 'delivery.ifc'])).toBe(
      false,
    );
    partial.models = [{ modelId: 'm', path: 'delivery.ifc' }];
    partial.ifcRecords = [{} as never];
    expect(engineeringSourceCacheMatchesFiles(partial, ['project.cbm', 'delivery.ifc'])).toBe(true);
  });

  it('marks an over-budget cache as explicitly disabled, not an error-only failure', () => {
    const result = {} as EngineeringBuildResult;
    markCacheFailure(result, Error('工程缓存无效：plain size'));
    expect(result.cacheDisabled).toBeUndefined();
    markCacheFailure(result, new GimError('RESOURCE_LIMIT', '缓存超限 (plain size)'));
    expect(result.cacheError).toContain('plain size');
    expect(result.cacheDisabled).toContain('384 MiB');
  });

  it('rejects source/parser/inventory changes and corrupt bytes', async () => {
    const model = await fixture(),
      encoded = await encodeEngineeringSources(model.sources, id);
    for (const changed of [
      { ...id, sourceSha256: 'b'.repeat(64) },
      { ...id, parserVersion: 'changed' },
      { ...id, entries: ['missing.cbm'] },
    ]) {
      await expect(decodeEngineeringSources(encoded.bytes, changed)).rejects.toThrow(
        '工程缓存无效',
      );
    }
    const broken = encoded.bytes.slice();
    broken[broken.length - 1] ^= 1;
    await expect(decodeEngineeringSources(broken, id)).rejects.toThrow();
    await expect(decodeEngineeringSources(encoded.bytes.subarray(0, 3), id)).rejects.toThrow(
      'size',
    );
    expect(() => engineeringCacheEntry({ ...id, sourceSha256: '../bad' }, 'sources')).toThrow(
      'source identity',
    );
  });

  it('binds entity artifacts to the exact source artifact and rejects lost memberships', async () => {
    const model = await fixture(),
      encoded = await encodeEngineeringSources(model.sources, id);
    const sources = await decodeEngineeringSources(encoded.bytes, id);
    const entities = await encodeEngineeringEntities(model.snapshot, sources, id);
    await expect(
      decodeEngineeringEntities(entities, { ...sources, digest: 'different-source-body' }, id),
    ).rejects.toThrow('input dependencies');
    model.snapshot.memberships.pop();
    await expect(encodeEngineeringEntities(model.snapshot, sources, id)).rejects.toThrow(
      'incomplete',
    );
  });

  it('rejects a source snapshot with documents outside the delivered inventory', async () => {
    const model = await fixture();
    await expect(
      encodeEngineeringSources(model.sources, { ...id, entries: ['project.cbm', 'unit.dev'] }),
    ).rejects.toThrow('source documents');
  });

  it('refuses invalid entity field types before an artifact can be published', async () => {
    const model = await fixture(),
      encoded = await encodeEngineeringSources(model.sources, id);
    const source = await decodeEngineeringSources(encoded.bytes, id);
    (model.snapshot.entities[0] as unknown as { name: unknown }).name = 123;
    await expect(encodeEngineeringEntities(model.snapshot, source, id)).rejects.toThrow(
      'shape is invalid',
    );
  });

  it('keeps incomplete sources browsable without publishing a complete cache', async () => {
    const missingIfc = await fixture({ 'unlinked.ifc': 'IFC' });
    expect(missingIfc.sources.complete).toBe(false);
    expect(missingIfc.snapshot.entities).toHaveLength(2);
    await expect(encodeEngineeringSources(missingIfc.sources, id)).rejects.toThrow(
      'incomplete sources',
    );
    const missingPart = await fixture({ 'unit.dev': 'SYMBOLNAME=主变压器\nSUBDEVICE0=absent.dev' });
    expect(missingPart.sources.incompleteReasons).toContain('source-reference-unresolved');
    await expect(encodeEngineeringSources(missingPart.sources, id)).rejects.toThrow(
      'incomplete sources',
    );
  });

  it('bounds decompression by the declared size', async () => {
    const encoded = await encodeEngineeringSources((await fixture()).sources, id);
    const length = new DataView(encoded.bytes.buffer).getUint32(0, true);
    const header = JSON.parse(new TextDecoder().decode(encoded.bytes.subarray(4, 4 + length)));
    const changed = new TextEncoder().encode(JSON.stringify({ ...header, plainBytes: 1 }));
    const invalid = new Uint8Array(4 + changed.length + encoded.bytes.length - 4 - length);
    new DataView(invalid.buffer).setUint32(0, changed.length, true);
    invalid.set(changed, 4);
    invalid.set(encoded.bytes.subarray(4 + length), 4 + changed.length);
    await expect(decodeEngineeringSources(invalid, id)).rejects.toThrow('expanded size');
  });
});
