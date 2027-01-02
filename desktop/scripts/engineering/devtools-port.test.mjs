import assert from 'node:assert/strict';
import { test } from 'node:test';
import { closeOwnedBrowser, waitForDevToolsPort } from './devtools-port.mjs';

const fsError = (code) => Object.assign(new Error(code), { code });

test('waits through a missing, locked and partially written Edge port file', async () => {
  const reads = [
    fsError('ENOENT'),
    fsError('EBUSY'),
    '',
    '49',
    '0\n',
    '65536\n',
    '49152\r\n/devtools/browser/test',
  ];
  const port = await waitForDevToolsPort(
    () => {
      const next = reads.shift();
      if (next instanceof Error) throw next;
      return next;
    },
    reads.length,
    0,
  );
  assert.equal(port, 49152);
  assert.equal(reads.length, 0);
});

test('reports a persistent lock after the retry budget and propagates unrelated errors immediately', async () => {
  const lock = fsError('EBUSY');
  let reads = 0;
  await assert.rejects(
    waitForDevToolsPort(
      () => {
        reads++;
        throw lock;
      },
      2,
      0,
    ),
    { cause: lock },
  );
  assert.equal(reads, 2);
  const failure = fsError('EIO');
  await assert.rejects(
    waitForDevToolsPort(() => {
      reads++;
      throw failure;
    }),
    (error) => error === failure,
  );
  assert.equal(reads, 3);
});

test('requests browser shutdown over its session even when the launcher has already exited', async () => {
  const socket = new EventTarget();
  const sent = [];
  socket.readyState = WebSocket.OPEN;
  socket.send = (data) => sent.push(JSON.parse(data));
  let finished = false;
  const stopping = closeOwnedBrowser(socket).then(() => {
    finished = true;
  });
  await Promise.resolve();
  assert.deepEqual(sent, [{ id: 0, method: 'Browser.close' }]);
  assert.equal(finished, false);
  socket.dispatchEvent(new Event('close'));
  await stopping;
  assert.equal(finished, true);
});
test('allows cleanup to continue on early startup failure, a broken channel or a missing close event', async () => {
  await closeOwnedBrowser(undefined);
  const socket = new EventTarget();
  socket.readyState = WebSocket.OPEN;
  socket.send = () => {
    throw Error('disconnected');
  };
  await closeOwnedBrowser(socket);
  socket.send = () => {};
  await closeOwnedBrowser(socket, 5);
});
