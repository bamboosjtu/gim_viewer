'use strict';

// Desktop plugin sidecar. The host passes one JSON request on stdin; progress and
// a single terminal result are written as JSON lines on stdout. Plugin logging is
// redirected to stderr so it cannot corrupt the protocol.

const https = require('node:https');
const { Module } = require('node:module');

const codes = new Set([
  'authentication',
  'busy',
  'permission',
  'network',
  'incomplete',
  'unsupported',
  'failed',
]);
const datasetError = (code) =>
  Object.assign(new Error('Plugin action failed'), { code: codes.has(code) ? code : 'failed' });
const MAX_BODY = 1024 * 1024;
const MAX_RESPONSE = 2 * 1024 * 1024;

function send(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}

function hostHttps(request) {
  return new Promise((resolve, reject) => {
    const url = new URL(String(request.url));
    const domains = Array.isArray(request.authorizedDomains) ? request.authorizedDomains : [];
    if (
      url.protocol !== 'https:' ||
      (url.port && url.port !== '443') ||
      url.hostname.toLowerCase().replace(/\.$/, '') !== url.hostname.toLowerCase() ||
      !domains.some((domain) => domain.toLowerCase() === url.hostname.toLowerCase())
    ) {
      reject(datasetError('permission'));
      return;
    }
    const method = String(request.method || 'GET').toUpperCase();
    const body = Buffer.from(String(request.body || ''), 'base64');
    if (
      !['GET', 'POST'].includes(method) ||
      (method === 'GET' && body.length) ||
      body.length > MAX_BODY
    ) {
      reject(datasetError('permission'));
      return;
    }
    const headers = {};
    for (const [name, value] of Object.entries(request.headers || {}))
      headers[name] = String(value);
    const call = https.request(
      url,
      { method, headers, rejectUnauthorized: true, timeout: 30000 },
      (reply) => {
        const chunks = [];
        let size = 0;
        reply.on('data', (chunk) => {
          size += chunk.length;
          if (size > MAX_RESPONSE) {
            call.destroy(datasetError('network'));
            return;
          }
          chunks.push(chunk);
        });
        reply.on('end', () => {
          const output = {};
          for (const [name, value] of Object.entries(reply.headers)) {
            const key = name.toLowerCase();
            output[key] = Array.isArray(value) ? value.map(String) : [String(value)];
          }
          resolve({
            status: reply.statusCode || 0,
            headers: output,
            body: Buffer.concat(chunks).toString('base64'),
          });
        });
      },
    );
    call.setTimeout(30000, () => call.destroy(datasetError('network')));
    call.on('error', (error) =>
      reject(error?.code === 'permission' ? error : datasetError('network')),
    );
    if (method === 'POST') call.write(body);
    call.end();
  });
}

async function main() {
  let text = '';
  for await (const chunk of process.stdin) {
    text += chunk;
    if (text.length > 32 * 1024 * 1024) throw datasetError('incomplete');
  }
  const data = JSON.parse(text);
  const readSettings = async (scope) => {
    if (scope !== 'installation' && scope !== 'project') throw datasetError('permission');
    return Object.freeze({ ...(data.settings[scope] || {}) });
  };
  const readResource = async (path) => {
    if (!Object.prototype.hasOwnProperty.call(data.resources || {}, path))
      throw datasetError('permission');
    return Buffer.from(data.resources[path], 'base64');
  };
  const entry = new Module('/plugin.cjs');
  entry.filename = entry.id;
  entry.paths = [];
  entry._compile(data.entry, entry.filename);
  const runtime = await entry.exports.createRuntime({
    installationId: data.request.installationId,
    readSettings,
    readResource,
    datasetError,
    https: (request) => hostHttps({ ...request, authorizedDomains: data.authorizedDomains }),
  });
  try {
    if (typeof runtime.query !== 'function' || typeof runtime.dispose !== 'function')
      throw datasetError('unsupported');
    if (data.test) {
      if (typeof runtime.testConnection !== 'function') throw datasetError('unsupported');
      await runtime.testConnection();
      send({ ok: true, rows: [] });
      return;
    }
    const rows = await runtime.query(
      Object.freeze(data.request),
      new AbortController().signal,
      (pages) => {
        if (Number.isSafeInteger(pages) && pages > 0) send({ pages });
      },
    );
    if (!Array.isArray(rows)) throw datasetError('incomplete');
    send({ ok: true, rows });
  } finally {
    await runtime.dispose?.();
  }
}

console.log = console.info = console.warn = console.debug = console.error;
main().catch((error) => {
  send({ ok: false, code: codes.has(error?.code) ? error.code : 'failed' });
  process.exitCode = 1;
});
