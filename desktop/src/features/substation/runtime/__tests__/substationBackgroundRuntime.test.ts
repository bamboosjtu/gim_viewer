import { describe, expect, it } from 'vitest';
import { SubstationBackgroundCoordinator } from '../substationBackgroundRuntime.js';

const tick = async (): Promise<void> => {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  await Promise.resolve();
};

describe('SubstationBackgroundCoordinator', () => {
  it('releases anchored DEV after the IFC tail even if no IFC frame was visible',async()=>{
    const order:string[]=[];
    const coordinator=new SubstationBackgroundCoordinator({session:{id:11},isCurrent:()=>true});
    coordinator.enqueue({task:'devGeometry',priority:2,heavy:false,startAfter:'coordinateAnchorReady',run:()=>{order.push('dev');}});
    coordinator.markCoordinateAnchorReady();await tick();expect(order).toEqual([]);
    coordinator.markAllIfcReady();await tick();expect(order).toEqual(['dev']);
  });
  it('builds the light device catalog at the coordinate anchor while IFC remains pending', async () => {
    const order: string[] = [];
    const coordinator = new SubstationBackgroundCoordinator({ session: { id: 10 }, isCurrent: () => true });
    coordinator.registerRemainingIfc(); coordinator.startRemainingIfc();
    coordinator.enqueue({ task: 'devGeometry', priority: 2, heavy: false, startAfter: 'coordinateAnchorReady', run: () => { order.push('catalog'); } });
    coordinator.markInteractive(); await tick(); expect(order).toEqual([]);
    coordinator.markCoordinateAnchorReady(); await tick(); expect(order).toEqual(['catalog']);
  });
  it('runs the anchored light lane while deferred writes hold the heavy lane', async () => {
    const done = gate(), order: string[] = [];
    const c = new SubstationBackgroundCoordinator({session:{id:9},isCurrent:()=>true});
    c.enqueue({task:'cachePersistence',priority:10,heavy:true,startAfter:'interactive',
      run:async()=>{order.push('write');await done.promise;}});
    c.markInteractive();
    await tick();
    c.enqueue({task:'devGeometry',priority:2,heavy:false,startAfter:'coordinateAnchorReady',
      run:()=>{order.push('dev');}});
    c.markCoordinateAnchorReady();
    await tick();
    expect(order).toEqual(['write','dev']);
    done.resolve();
    await tick();
    expect(c.snapshot().every(t=>t.state==='completed')).toBe(true);
  });

  it('cancels queued tasks after the session becomes stale and never runs them', async () => {
    let current = true;
    let ran = false;
    const states: string[] = [];
    const coordinator = new SubstationBackgroundCoordinator({
      session: { id: 2 },
      isCurrent: () => current,
      onEvent: (event) => states.push(`${event.task}:${event.state}`),
    });
    coordinator.enqueue({
      task: 'devGeometry',
      priority: 1,
      heavy: true,
      startAfter: 'allIfcReady',
      run: async () => { ran = true; },
    });
    current = false;
    coordinator.cancelPending();
    coordinator.markAllIfcReady();
    await tick();
    expect(ran).toBe(false);
    expect(states).toContain('devGeometry:cancelled');
  });

  it('keeps remainingIfc as a manual marker even if interactive is marked first', async () => {
    let current = true;
    const states: string[] = [];
    const coordinator = new SubstationBackgroundCoordinator({
      session: { id: 3 },
      isCurrent: () => current,
      onEvent: (event) => states.push(`${event.task}:${event.state}`),
    });
    coordinator.registerRemainingIfc();
    coordinator.markInteractive();
    await tick();
    expect(states).not.toContain('remainingIfc:running');

    coordinator.startRemainingIfc();
    expect(states).toContain('remainingIfc:running');
    coordinator.completeRemainingIfc();
    expect(states).toContain('remainingIfc:completed');
    current = false;
  });

  it('deduplicates a selected fine request and lets it run before queued background work', async () => {
    let current = true;
    const order: string[] = [];
    const coordinator = new SubstationBackgroundCoordinator({ session: { id: 5 }, isCurrent: () => current });
    coordinator.enqueue({ task: 'cachePersistence', priority: 10, heavy: true,
      startAfter: 'allIfcReady', run: async () => { order.push('ordinary'); } });
    coordinator.markInteractive();
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const first = coordinator.enqueueUserIfcFine('selected-A', async () => { order.push('selected'); await held; });
    const duplicate = coordinator.enqueueUserIfcFine('selected-A', async () => { order.push('duplicate'); });
    expect(duplicate.promise).toBe(first.promise);
    coordinator.markAllIfcReady();
    await tick();
    expect(order).toEqual(['selected']);
    release();
    await first.promise;
    await tick(); await tick();
    expect(order).toEqual(['selected', 'ordinary']);
    current = false;
  });

  it('cancels a selected fine request only while it is queued', async () => {
    let current = true;
    const coordinator = new SubstationBackgroundCoordinator({ session: { id: 6 }, isCurrent: () => current });
    coordinator.markInteractive();
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const active = coordinator.enqueueUserIfcFine('active', () => held);
    await tick();
    const queued = coordinator.enqueueUserIfcFine('queued', async () => { throw new Error('must not run'); });
    const observed = queued.promise.catch((error: Error) => error.name);
    expect(queued.cancel()).toBe(true);
    await expect(observed).resolves.toBe('AbortError');
    expect(active.cancel()).toBe(false);
    release(); await active.promise;
    current = false;
  });
});

function gate(){let resolve!:()=>void;const promise=new Promise<void>(r=>resolve=r);return{promise,resolve};}

it.each(['success', 'failure', 'switch'])('releases or cancels queued precision work after %s', async mode => {
  let current = true;
  const held = gate(), order: string[] = [];
  const c = new SubstationBackgroundCoordinator({session:{id:21},isCurrent:()=>current});
  c.markInteractive();
  const first = c.enqueueUserIfcFine('A', async () => {
    order.push('A');
    await held.promise;
    if (mode === 'failure') throw Error('fine failed');
  });
  const second = c.enqueueUserIfcFine('B', async () => { order.push('B'); });
  const outcome = Promise.allSettled([first.promise, second.promise]);
  await tick();
  expect(order).toEqual(['A']);
  if (mode === 'switch') { current = false; c.cancelPending(); }
  held.resolve();
  const [one, two] = await outcome;
  expect(one.status).toBe(mode === 'failure' ? 'rejected' : 'fulfilled');
  expect(two.status).toBe(mode === 'switch' ? 'rejected' : 'fulfilled');
  expect(order).toEqual(mode === 'switch' ? ['A'] : ['A','B']);
});

it('isolates failed spatial and diagram results without reporting a successful task', async () => {
  const { createDeferredIfcTasks } = await import('../substationIfcDeferred.js');
  const c = new SubstationBackgroundCoordinator({session:{id:1},isCurrent:()=>true});
  c.markInteractive();
  createDeferredIfcTasks({startSpatialSemantic:async()=>false,startStdSld:async()=>false}, c, ()=>true)('interactive');
  await tick();
  expect(c.snapshot().map(t=>t.state)).toEqual(['failed','failed']);
});

it('does not duplicate a drawing request when the IFC tail follows the first paint', async () => {
  const { createDeferredIfcTasks } = await import('../substationIfcDeferred.js');
  const slow = gate(), calls: string[] = [];
  const c = new SubstationBackgroundCoordinator({session:{id:3}, isCurrent:()=>true});
  const start = createDeferredIfcTasks({
    startStdSld: async () => { calls.push('drawing'); await slow.promise; return true; },
  }, c, ()=>true);
  c.markInteractive();
  start('interactive');
  await tick();
  expect(calls).toEqual(['drawing']);
  c.markAllIfcReady();
  start();
  slow.resolve();
  await tick();
  start();
  await tick();
  expect(calls).toEqual(['drawing']);
  expect(c.snapshot()).toMatchObject([{ task: 'stdSld', state: 'completed' }]);
});

it('retains completed DEV and spatial tasks when a drawing completes after a session change', async () => {
  const { createDeferredIfcTasks } = await import('../substationIfcDeferred.js');
  const slow = gate();
  let current = true;
  const c = new SubstationBackgroundCoordinator({session:{id:4},isCurrent:()=>current});
  c.markInteractive();
  c.enqueue({task:'devGeometry',priority:2,heavy:false,startAfter:'interactive',run:()=>{}});
  const start = createDeferredIfcTasks({
    startSpatialSemantic:async()=>true,
    startStdSld:async()=>{await slow.promise;return true;},
  },c,()=>current);
  start('interactive');
  await tick();
  expect(c.snapshot().filter(t=>t.state==='completed').map(t=>t.task).sort()).toEqual(['devGeometry','spatialSemanticCacheRestore']);
  current=false;
  slow.resolve();
  await tick();
  expect(c.snapshot().find(t=>t.task==='stdSld')?.state).toBe('cancelled');
});
