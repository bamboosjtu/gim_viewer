import { expect, it } from 'vitest';
import { ProjectSessionState } from '../../app/session/projectSessionState.js';
import { geometryWorkSnapshot, reserveIfcGeometryWork } from '../geometryWorkGate.js';

it('releases old and queued reservations without publishing completion into a new project', async () => {
  const sessions = new ProjectSessionState(() => {});
  sessions.activate(1);
  const active = await reserveIfcGeometryWork();
  active.start();
  const pending = reserveIfcGeometryWork();
  sessions.activate(2);
  active.release();
  const old = await pending;
  old.start();
  old.release();
  expect(geometryWorkSnapshot()).toMatchObject({ ifcActive: 0, ifcCompleted: false });
  const current = await reserveIfcGeometryWork();
  current.start();
  current.release();
  expect(geometryWorkSnapshot().ifcCompleted).toBe(true);
});
