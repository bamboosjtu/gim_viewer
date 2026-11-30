import type { AppState } from '../../../app/state.js';
import type { SessionScope } from '../../../shared/sessionScope.js';
import { getViewerRuntimeWithUI } from '../../../services/presentation/viewerUIBinding.js';
import {
  acceptsNavigationAction,
  type NavigationAction,
} from '../../../shared/viewerNavigationCommands.js';
import { PatrolSession } from './patrolSession.js';
import { PatrolEntry } from './patrolEntry.js';
import { startWalking, operateWalker } from './patrolWalking.js';
import { exitPatrol, disposePatrol } from './patrolExit.js';

export async function bindPatrol(
  state: AppState,
  scope: SessionScope,
  show: (message: string) => void,
) {
  const { ctx, patrol } = await getViewerRuntimeWithUI(state, show);
  const canvas = ctx.world.renderer?.three.domElement;
  if (!scope.isCurrent() || !patrol || !canvas) return;
  const session = new PatrolSession(state, scope, ctx, patrol, canvas, show);
  const entry = new PatrolEntry(session),
    { port } = session;
  const execute = patrolActions(session, entry);
  canvas.addEventListener('click', entry.choose.bind(entry), { signal: scope.signal });
  port.execute = (action) => {
    void execute(action).catch(async (error) => {
      if (!scope.isCurrent()) return;
      show(String(error));
      if (action === 'exit') port.set('orbit');
      else if (action === 'start' || !session.walker || !session.alive(session.run))
        await exitPatrol(session, entry);
      else {
        port.set('paused', String(error));
        session.walker.stop();
      }
    });
  };
  scope.own(() => disposePatrol(session, entry));
  port.execute('prepare');
}
function patrolActions(session: PatrolSession, entry: PatrolEntry) {
  const { port, scope, door } = session;
  let switching = false;
  let interrupted: 'exit' | 'pause' | undefined;
  async function start(owner: AbortController) {
    switching = true;
    try {
      await startWalking(session, owner);
      if (!session.alive(owner)) return;
      if ((!document.hasFocus() || document.hidden) && !interrupted) interrupted = 'pause';
    } catch (error) {
      interrupted = undefined;
      throw error;
    } finally {
      switching = false;
    }
  }
  return async function execute(action: NavigationAction): Promise<void> {
    if (!scope.isCurrent()) return;
    if (switching) {
      if (action === 'exit' || (action === 'pause' && interrupted !== 'exit')) interrupted = action;
      return;
    }
    if (!acceptsNavigationAction(port.mode, action)) return;
    if (action === 'exit') {
      door.reset();
      return exitPatrol(session, entry);
    }
    if (action === 'prepare') return entry.prepare();
    const owner = session.run;
    if (!owner || !session.alive(owner)) return;
    if (action === 'pickStart') {
      if (!port.compiling) entry.pickStart();
      return;
    }
    if (action === 'pause' && !session.walker) return exitPatrol(session, entry);
    if (action !== 'pause' && !session.frameValid()) {
      return handleFrameChange(session, entry);
    }
    if (action !== 'start') return operateWalker(session, owner, action);
    await start(owner);
    if (!session.alive(owner)) return;
    if (interrupted) {
      const next = interrupted;
      interrupted = undefined;
      await execute(next);
    }
  };
}

async function handleFrameChange(session: PatrolSession, entry: PatrolEntry) {
  const { port } = session;
  session.pendingDoor?.abort();
  if (session.walker) {
    port.set('paused', '坐标框架或几何批次已变更，请退出后重新选择入口');
    session.walker.stop();
  } else {
    await exitPatrol(session, entry);
    session.show('坐标框架或几何批次已变更，请重新选择入口');
  }
}
