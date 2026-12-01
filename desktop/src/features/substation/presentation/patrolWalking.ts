import type { PatrolPose } from '@gim/patrol-core/navigation';
import type { PatrolSession } from './patrolSession.js';
import { freezeOrbit } from '../../../viewer/patrol/patrolContextSnapshot.js';
import { FirstPersonController } from '../../../viewer/patrol/firstPersonController.js';
import type { PatrolOperationMode } from '../../../viewer/patrol/patrolSessionController.js';
import type { NavigationAction } from '../../../shared/viewerNavigationCommands.js';
import { capturePatrolWorkspace } from './patrolWorkspace.js';

export async function startWalking(session: PatrolSession, owner: AbortController) {
  const { state, scope, ctx, patrol, canvas, cam, show, entry, frame, nav, frameValid } = session;
  if (!entry || !frame) return;
  session.snapshot = capturePatrolWorkspace(state, scope, ctx, patrol, show);
  session.snapshot.hideGrid();
  if (!session.home) session.home = entry;
  if (session.snapshot.only)
    state.selection.patrolIsolation = {
      engineering: state.selection.engineeringSelection,
      representation: state.selection.representationSelection,
    };
  state.viewState.viewHistory?.interruptRestore();
  freezeOrbit(cam, session.snapshot.camera);
  state.viewState.viewHistory?.suspend?.();
  state.viewState.cameraNavigationVersion++;
  state.viewState.viewerUserInteracted = true;
  session.walker = new FirstPersonController(
    ctx,
    canvas,
    session.port,
    nav,
    frame.matrix.clone(),
    entry,
    scope.session.generation,
    frameValid,
  );
  // Request pointer lock while the toolbar click still carries activation.
  session.walker.walk();
  await cam.projection.set('Perspective');
  if (!session.alive(owner)) return;
  session.startTrace();
  session.walker.takeCamera();
}
function endMeasurement(session: PatrolSession) {
  const { port, snapshot } = session,
    tools = session.state.viewerCommands;
  port.measuring = false;
  if (snapshot) {
    tools.snapshot.tool = snapshot.tool.tool;
    tools.snapshot.first = undefined;
    tools.notify();
  }
}
export async function operateWalker(
  session: PatrolSession,
  owner: AbortController,
  action: NavigationAction,
) {
  const { walker, port, door, patrol, operations, home, snapshot } = session;
  const tools = session.state.viewerCommands;
  if (!walker) return;
  if (action === 'door') return interactAhead(session, owner, walker);
  session.pendingDoor?.abort();
  const operate = (
    mode: PatrolOperationMode,
    message: string,
    work: (signal: AbortSignal) => Promise<() => void>,
  ) =>
    operations.run(
      port,
      owner.signal,
      mode,
      message,
      () => walker.stop(),
      work,
      (error) => {
        if (session.alive(owner) && session.walker) port.set('paused', error);
      },
    );
  if (action === 'pause') {
    await operate('restoringSelection', '正在恢复巡视选择', async () => {
      endMeasurement(session);
      await snapshot?.restoreSelection();
      return () => port.set('paused');
    });
    return;
  }
  if (action === 'resume') {
    const person = walker;
    const resume = () => {
      person.walk();
      door.refresh();
    };
    endMeasurement(session);
    if (!snapshot?.needsSelectionRestore()) resume();
    else
      await operate('restoringSelection', '正在恢复巡视选择', async () => {
        await snapshot?.restoreSelection();
        return resume;
      });
  } else if (action === 'inspect') {
    await operate('pickingDevice', '正在检查准星设备', async () => {
      if (snapshot) snapshot.inspectionChanged = true;
      await patrol.inspect();
      return () => port.set('inspecting', port.message === '正在检查准星设备' ? '' : port.message);
    });
  } else if (action === 'measure') {
    port.measuring = true;
    tools.snapshot.first = undefined;
    tools.snapshot.tool = 'distance';
    tools.notify();
    port.set('inspecting', '点击两个可见表面测距');
  } else if (action === 'return' && home) {
    await operate('returning', '正在确认入口支撑与净空', (signal) =>
      returnToEntry(session, walker, home, signal),
    );
  }
}

function crossOpening(session: PatrolSession, walker: FirstPersonController, id: string) {
  const rail = session.nav.isRailing(id);
  if (!rail && !session.nav.isWindow(id)) return false;
  const pose = walker.position();
  const next = rail ? session.nav.crossRailing(id, pose) : session.nav.crossWindow(id, pose);
  if (next) walker.relocate(next);
  const action = rail ? '已翻越栏杆' : '已穿过窗户';
  session.port.set('walking', next ? action : '另一侧没有可用落脚点或通道受阻');
  session.door.refresh();
  return true;
}

async function interactAhead(
  session: PatrolSession,
  owner: AbortController,
  walker: FirstPersonController,
) {
  if (session.pendingDoor) return;
  const operation = new AbortController();
  session.pendingDoor = operation;
  const signal = AbortSignal.any([operation.signal, owner.signal]);
  const current = () => !signal.aborted && session.frameValid() && session.port.mode === 'walking';
  try {
    const id = session.door.pick();
    if (!current()) return;
    if (id && crossOpening(session, walker, id)) return;
    const message = id
      ? await session.nav.toggleDoor(id, walker.feet, signal, () => {
          if (current()) walker.retryMovement();
        })
      : '请靠近并面向门、窗或栏杆';
    if (!current()) return;
    session.port.set('walking', message);
    if (id) {
      walker.retryMovement();
      session.door.refresh();
    }
  } catch (error) {
    if (current()) session.port.set('walking', String(error));
  } finally {
    if (session.pendingDoor === operation) session.pendingDoor = undefined;
  }
}

async function returnToEntry(
  session: PatrolSession,
  person: FirstPersonController,
  target: PatrolPose,
  signal: AbortSignal,
) {
  const { port, snapshot } = session;
  endMeasurement(session);
  await snapshot?.restoreSelection();
  signal.throwIfAborted();
  const destination = session.verified(target);
  return () => {
    if (!destination || !session.frameValid()) {
      port.set('paused', '入口不可用，已保留当前位置');
      return;
    }
    person.relocate(destination);
    port.set('paused', port.gateHome ? '已返回站区大门' : '已返回巡视入口');
  };
}
