import {beforeEach,it,expect,vi} from 'vitest';
const mocks=vi.hoisted(()=>({invoke:vi.fn()}));
vi.mock('@tauri-apps/api/core',()=>({invoke:mocks.invoke,isTauri:()=>true,Channel:class {}}));
vi.mock('@tauri-apps/api/event',()=>({listen:vi.fn()}));
import {getSettings,readSource,chooseNativeFile,readEntries,commit} from '../bridge.js';
import type { PowerlineProject } from '@gim/powerline-core';

beforeEach(()=>{mocks.invoke.mockReset();});
it('normalizes application and platform plugin errors with the same v1 codes',async()=>{
  mocks.invoke.mockRejectedValue({code:'SOURCE_CHANGED',message:'任意语言'});
  await expect(getSettings()).rejects.toMatchObject({code:'SOURCE_CHANGED',message:'任意语言'});
  mocks.invoke.mockRejectedValue({code:'BACKEND_UNAVAILABLE',message:'platform unavailable'});
  await expect(chooseNativeFile(()=>{})).rejects.toMatchObject({code:'BACKEND_UNAVAILABLE'});
});
it('preserves successful source bytes and rejects legacy error strings as protocol failures',async()=>{
  mocks.invoke.mockResolvedValue('KEY=A=B');
  await expect(readSource('id','DEV/a.dev')).resolves.toBe('KEY=A=B');
  expect(mocks.invoke).toHaveBeenCalledWith('read_source',{id:'id',path:'DEV/a.dev'});
  mocks.invoke.mockRejectedValue('source materializing');
  await expect(readSource('id','DEV/a.dev')).rejects.toMatchObject({code:'PROTOCOL_INVALID'});
});

it("requires a matching project session for native line reads and cache commits", async () => {
  const session = { id: "p1", sourceSha256: "source", generation: 7 };
  const project = { id: "p1" } as PowerlineProject;
  await expect(readEntries("p1")).rejects.toMatchObject({
    code: "SESSION_SUPERSEDED",
  });
  await expect(commit(project, { ...session, id: "p2" })).rejects.toMatchObject(
    { code: "SESSION_SUPERSEDED" },
  );
  expect(mocks.invoke).not.toHaveBeenCalled();
  await readEntries("p1", session);
  await commit(project, session);
  expect(mocks.invoke).toHaveBeenCalledWith(
    "read_text_entries",
    expect.objectContaining({ session }),
  );
  expect(mocks.invoke).toHaveBeenCalledWith(
    "commit_project",
    expect.objectContaining({ session }),
  );
});
