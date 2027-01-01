import { expect, it, vi } from 'vitest';
import { prepareFileEntryIndex, getFileEntryIndex, createEntryIndex, createEntryResolver, getFileEntryResolver, sourceReferenceCandidates } from '../entryResolver.js';

it('resolves actual relative/global paths and refuses ambiguous or case-colliding entries', () => {
  const resolve = createEntryResolver(['assets/unit.dev', 'shared/item.phm', 'left/item.mod', 'right/item.mod', 'A.dev', 'a.dev']);
  expect(resolve('../shared/item.phm', 'assets/unit.dev')).toBe('shared/item.phm');
  expect(resolve('UNIT.DEV')).toBe('assets/unit.dev');
  expect(resolve('item.mod')).toBeNull(); expect(resolve('item.mod', 'right/part.phm')).toBe('right/item.mod');
  expect(resolve('A.dev')).toBeNull(); expect(resolve('missing.mod')).toBeNull();
});

it('reuses the archive index during hydration and isolates changed inventories', () => {
  const files = new Map<string, unknown>([['left/item.mod', 'original']]);
  const keys = vi.spyOn(files, 'keys');
  const resolve = getFileEntryResolver(files);
  files.set('left/item.mod', 'hydrated');
  for (let request = 0; request < 256; request++) {
    expect(getFileEntryResolver(files)).toBe(resolve);
    expect(getFileEntryResolver(files)('ITEM.MOD', 'left/part.dev')).toBe('left/item.mod');
  }
  expect(keys).toHaveBeenCalledTimes(1);
  files.set('right/item.mod', 'other');
  expect(getFileEntryResolver(files)('item.mod')).toBeNull();
  expect(keys).toHaveBeenCalledTimes(2);
  expect(getFileEntryResolver(new Map([['other/item.mod', 'new source']]))('item.mod')).toBe('other/item.mod');
});

it('resolves the IFC exporter suffix only for IFC targets, preserving ambiguity',()=>{
 const index=createEntryIndex(['A/model.IFC','B/model.IFC','A/part.dev']);
 expect(sourceReferenceCandidates(index,'model.ifc$','A/network.cbm')).toEqual(['A/model.IFC']);
 expect(sourceReferenceCandidates(index,'model.ifc$','project.cbm')).toHaveLength(2);
 expect(sourceReferenceCandidates(index,'part.dev$','A/network.cbm')).toEqual([]);
});

it('shares a completed incremental index without losing aliases or scanning twice',async()=>{
  const files=new Map(Array.from({length:1024},(_,i)=>['base/'+i+'/part.dev',i] as const));
  const keys=vi.spyOn(files,'keys');
  const checkpoint=vi.fn(async()=>{files.set('base/0/part.dev',2)});
  const index=await prepareFileEntryIndex(files,checkpoint);
  expect(index.resolve('../0/PART.DEV','base/1/a.cbm')).toBe('base/0/part.dev');
  expect(index.basenameCandidates('part.dev')).toHaveLength(1024);
  expect(index.resolve('part.dev')).toBeNull();
  expect(getFileEntryIndex(files)).toBe(index);
  expect(keys).toHaveBeenCalledOnce();
  expect(checkpoint).toHaveBeenCalledTimes(2);
});
it('does not publish partial results after cancellation or an inventory change',async()=>{
  const files=new Map(Array.from({length:513},(_,i)=>[String(i),i] as const));
  await expect(prepareFileEntryIndex(files,async()=>{throw Error('expired')})).rejects.toThrow('expired');
  await expect(prepareFileEntryIndex(files,async()=>{files.set('another',9)})).rejects.toThrow('inventory');
  expect(getFileEntryIndex(files).resolve('another')).toBe('another');
});
