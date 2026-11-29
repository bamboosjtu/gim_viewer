import type { PatrolSession } from './patrolSession.js';
import type { PatrolEntry } from './patrolEntry.js';
import { restoreOrbit } from '../../../viewer/patrol/patrolContextSnapshot.js';
import { restorePatrolContext } from '../../../viewer/patrol/patrolSessionController.js';

export async function exitPatrol(session: PatrolSession, entry: PatrolEntry) {
  const { port, cam, scope, hub, show, state, nav, operations } = session;
  const s = session.snapshot;
  port.set('exiting', '正在恢复自由浏览');
  if (s) cam.controls.enabled = false;
  operations.cancel();
  if (session.walker && session.frameValid()) session.last = session.walker.position();
  entry.cancel();
  session.run?.abort();
  session.run = undefined;
  session.stopTrace();
  session.walker?.dispose();
  session.walker = undefined;
  port.measuring = port.estimated = port.compiling = false;
  port.unknownSourceCount = 0;
  const current = () => scope.isCurrent();
  try {
    const failures = await restorePatrolContext(current, [
      ['门扇', () => nav.leave()],
      [
        '相机',
        async () => {
          if (!s) return;
          const token = hub.claim('orbit', scope.session.generation);
          if (session.frameValid())
            await restoreOrbit(
              cam,
              { ...s.camera, enabled: false },
              () => current() && hub.current === token,
            );
          else state.viewState.stationOverview?.();
          if (current()) hub.publish(token);
        },
      ],
      ['选择', () => s?.restoreSelection()],
      ['显隐', () => s?.restoreVisibility()],
      ['工具', () => s?.restoreTools()],
    ]);
    if (current() && failures.length) show('已退出巡视，未能恢复' + failures.join('、'));
  } finally {
    if (current()) {
      if (s) {
        s.restoreGrid();
        Object.assign(cam.controls.mouseButtons, s.camera.buttons);
        cam.controls.enabled = s.camera.enabled;
        state.viewState.viewHistory?.resume?.();
      }
      port.set('orbit');
    }
    session.snapshot = undefined;
  }
}

export function disposePatrol(session: PatrolSession, entry: PatrolEntry) {
  const { cam, hub, state, nav, port, door, snapshot, operations } = session;
  entry.cancel();
  session.stopTrace();
  port.evidence = undefined;
  session.unsubscribeDoor();
  door.reset();
  operations.cancel();
  session.run?.abort();
  session.walker?.dispose();
  nav.dispose();
  if (snapshot) {
    snapshot.restoreGrid();
    cam.controls.enabled = snapshot.camera.enabled;
    Object.assign(cam.controls.mouseButtons, snapshot.camera.buttons);
  }
  port.gateHome = port.pickingStart = false;
  session.home = session.last = undefined;
  hub.claim('orbit', state.projectGeneration);
  session.snapshot = undefined;
  state.selection.patrolIsolation = undefined;
  port.measuring = port.compiling = false;
  port.set('orbit');
}
