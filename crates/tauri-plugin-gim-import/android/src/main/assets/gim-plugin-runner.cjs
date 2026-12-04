'use strict';

const fs = require('node:fs');
const { Module } = require('node:module');
const [input, output, broker] = process.argv.slice(1).map(Number);
const codes = new Set(['authentication', 'busy', 'permission', 'network', 'incomplete', 'unsupported', 'failed']);
const limit = 32 * 1024 * 1024;
const datasetError = code => Object.assign(new Error('Plugin action failed'), {code: codes.has(code) ? code : 'failed'});

function readExact(fd, size) {
  const bytes = Buffer.alloc(size);
  for (let offset = 0; offset < size;) {
    const n = fs.readSync(fd, bytes, offset, size - offset);
    if (!n) throw datasetError('network');
    offset += n;
  }
  return bytes;
}

// The host alone authorizes and performs network I/O. The isolated service has no INTERNET permission.
async function https(request) {
  if (!Number.isInteger(broker) || broker < 0) throw datasetError('permission');
  const bytes = Buffer.from(JSON.stringify(request));
  if (bytes.length > 2 * 1024 * 1024) throw datasetError('permission');
  const header = Buffer.alloc(4);
  header.writeUInt32BE(bytes.length);
  for (const buf of [header, bytes]) {
    for (let offset = 0; offset < buf.length;) offset += fs.writeSync(broker, buf, offset, buf.length - offset);
  }
  const size = readExact(broker, 4).readUInt32BE();
  if (!size || size > 4 * 1024 * 1024) throw datasetError('network');
  const response = JSON.parse(readExact(broker, size).toString('utf8'));
  if (response.ok !== true) throw datasetError(response.code);
  return {status: response.status, headers: response.headers, body: response.body};
}

function send(message) {
  const bytes = Buffer.from(JSON.stringify(message) + '\n');
  if (bytes.byteLength > limit) throw datasetError('incomplete');
  let sent = 0;
  while (sent < bytes.byteLength) sent += fs.writeSync(output, bytes, sent, bytes.byteLength - sent);
}

async function execute() {
  const data = JSON.parse(fs.readFileSync(input, 'utf8'));
  const entry = new Module('/plugin.cjs');
  entry.filename = entry.id;
  entry.paths = [];
  entry._compile(data.entry, entry.filename);
  const readSettings = async scope => {
    if (scope !== 'installation' && scope !== 'project') throw datasetError('permission');
    return Object.freeze({...data.settings[scope]});
  };
  const readResource = async path => {
    if (!Object.hasOwn(data.resources, path)) throw datasetError('permission');
    return Buffer.from(data.resources[path], 'base64');
  };
  const runtime = await entry.exports.createRuntime({
    installationId: data.request.installationId, readSettings, readResource, datasetError, https,
  });
  try {
    if (typeof runtime.query !== 'function' || typeof runtime.dispose !== 'function') throw datasetError('unsupported');
    if (data.probe) return [];
    if (data.test) {
      if (typeof runtime.testConnection !== 'function') throw datasetError('unsupported');
      await runtime.testConnection();
      return [];
    }
    const rows = await runtime.query(Object.freeze(data.request), new AbortController().signal, pages => {
      if (Number.isSafeInteger(pages) && pages > 0) send({pages});
    });
    if (!Array.isArray(rows)) throw datasetError('incomplete');
    return rows;
  } finally {
    await runtime.dispose?.();
  }
}

execute().then(rows => send({ok: true, rows})).catch(error => {
  send({ok: false, code: codes.has(error?.code) ? error.code : 'failed'});
});
