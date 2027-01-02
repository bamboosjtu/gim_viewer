/** Own headless Edge/profile and loopback Vite only; never attaches to user tabs. */
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { dirname, resolve, join } from 'node:path';
import { closeOwnedBrowser, waitForDevToolsPort } from './devtools-port.mjs';

const edge = process.argv[2] ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const port = Number(process.argv[3] ?? 14357),
  origin = `http://127.0.0.1:${port}`;
const sourceOnly = process.argv[4] === 'source-input',
  checkName = sourceOnly ? 'runEngineeringSourceInputCheck' : 'runEngineeringWorkerCheck';
const patrol = process.argv[4] === 'patrol',
  page = patrol ? 'patrol-contract' : 'worker-check',
  check = patrol ? 'runPatrolContract' : checkName;
const out = resolve(sourceOnly ? '../output/log' : '../output/engineering-worker');
const workspace = await realpath(resolve(import.meta.dirname, '../../..'));
const profiles = join(workspace, 'tmp', 'engineering-worker');
mkdirSync(out, { recursive: true });
mkdirSync(profiles, { recursive: true });
if ((await realpath(profiles)) !== profiles) throw Error('Unexpected browser profile directory');
const profile = await mkdtemp(join(profiles, 'profile-'));
const vite = spawn(
  process.execPath,
  ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
  { windowsHide: true, stdio: 'ignore' },
);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let browser, socket;
const pending = new Map();
try {
  let ready = false;
  for (let i = 0; i < 100; i++) {
    if (vite.exitCode !== null) throw Error(`Owned Vite exited: ${vite.exitCode}`);
    try {
      const r = await fetch(`${origin}/tests/engineering/${page}.html`);
      if (r.ok) {
        ready = true;
        break;
      }
    } catch {}
    await delay(100);
  }
  if (!ready) throw Error('Owned Vite did not become ready');
  browser = spawn(
    edge,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      'about:blank',
    ],
    { windowsHide: true, stdio: 'ignore' },
  );
  const portFile = join(profile, 'DevToolsActivePort');
  const debugPort = await waitForDevToolsPort(() => readFile(portFile, 'utf8'));
  const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
  socket = new WebSocket(targets.find((row) => row.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  let serial = 0,
    moduleError;
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data),
      request = pending.get(message.id);
    if (message.method === 'Runtime.exceptionThrown')
      moduleError =
        message.params.exceptionDetails.exception?.description ??
        message.params.exceptionDetails.text;
    if (!request) return;
    pending.delete(message.id);
    clearTimeout(request.timer);
    message.error
      ? request.reject(Error(JSON.stringify(message.error)))
      : request.resolve(message.result);
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++serial,
        timer = setTimeout(() => {
          pending.delete(id);
          reject(Error(`CDP timeout: ${method}`));
        }, 30000);
      pending.set(id, { resolve, reject, timer });
      socket.send(JSON.stringify({ id, method, params }));
    });
  await send('Runtime.enable');
  await send('Page.navigate', { url: `${origin}/tests/engineering/${page}.html` });
  ready = false;
  // Cold Vite dependency preparation can take longer than page navigation.
  const moduleDeadline = Date.now() + 60000;
  while (Date.now() < moduleDeadline) {
    if (moduleError) throw Error(moduleError);
    const r = await send('Runtime.evaluate', {
      expression: `typeof globalThis[${JSON.stringify(check)}]`,
      returnByValue: true,
    });
    if (r.result?.value === 'function') {
      ready = true;
      break;
    }
    await delay(100);
  }
  if (!ready) throw Error('Engineering browser modules did not load: ' + page);
  const result = await send('Runtime.evaluate', {
    expression: `globalThis[${JSON.stringify(check)}]()`,
    awaitPromise: true,
    returnByValue: true,
  });
  if (result.exceptionDetails) throw Error(JSON.stringify(result.exceptionDetails));
  if (result.result?.value?.passed !== true) throw Error('Engineering Worker check failed');
  writeFileSync(
    join(
      out,
      patrol ? 'patrol-browser.json' : sourceOnly ? 'source-input-browser.json' : 'result.json',
    ),
    JSON.stringify(result.result.value, null, 2),
  );
  console.log(JSON.stringify(result.result.value, null, 2));
} finally {
  for (const request of pending.values()) clearTimeout(request.timer);
  await closeOwnedBrowser(socket);
  socket?.close();
  for (const child of [browser, vite])
    if (child?.pid && child.exitCode === null) {
      try {
        execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore',
        });
      } catch {
        if (child.exitCode === null && child.signalCode === null) child.kill();
      }
    }
  if (dirname(profile) !== profiles || (await realpath(profile)) !== profile)
    throw Error('Unexpected browser profile path');
  await rm(profile, { recursive: true, maxRetries: 10, retryDelay: 100 });
}
