// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Marco Gernand

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import test from 'node:test';
import { createServer } from '../src/mcp.js';
import { tools } from '../src/tools.js';
import { setup } from './helpers.js';

test('MCP: initialize, list tools, call tool, structured errors', async (t) => {
  const { mailbox, gh } = setup(t);
  gh.addIssue(3, { labels: [{ name: 'to:agent-a' }] });
  const server = createServer({ name: 'agent-postbox', version: '0.0.0-test', tools: tools(mailbox) });
  const init = await server.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '0' } } });
  assert.equal(init.result.protocolVersion, '2025-03-26');
  assert.equal(await server.handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  const list = await server.handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.deepEqual(list.result.tools.map((x) => x.name), ['inbox', 'read', 'comment', 'label', 'propose', 'review', 'handoff_create', 'handoff_read', 'handoff_ack']);
  const call = await server.handle({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'inbox', arguments: {} } });
  assert.equal(call.result.isError, undefined);
  assert.equal(call.result.structuredContent.items[0].number, 3);
  const bad = await server.handle({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'comment', arguments: { number: 3, body: 'x', repo: 'other/repo' } } });
  assert.equal(bad.result.isError, true);
  assert.match(bad.result.content[0].text, /not allowed/);
  const policy = await server.handle({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'label', arguments: { number: 3, add: ['approved'] } } });
  assert.equal(JSON.parse(policy.result.content[0].text).error, 'POLICY');
  const unknown = await server.handle({ jsonrpc: '2.0', id: 6, method: 'resources/list' });
  assert.equal(unknown.error.code, -32601);
});

test('MCP: tool descriptions stay small (context budget)', (t) => {
  const { mailbox } = setup(t);
  const size = JSON.stringify(tools(mailbox).map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))).length;
  assert.ok(size < 4500, `tool definitions are ${size} chars`);
});

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

async function withStdio(args, options, run) {
  const child = spawn(process.execPath, [cli, 'serve', ...args], { ...options, timeout: 15000, killSignal: 'SIGKILL' });
  const closed = once(child, 'close');
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const send = async (message) => {
    child.stdin.write(JSON.stringify(message) + '\n');
    const { done, value } = await lines.next();
    assert.ok(!done, 'CLI closed before replying: ' + stderr);
    return JSON.parse(value);
  };
  try {
    await run(send);
  } finally {
    // Windows keeps the working directory locked until the child exits.
    child.kill('SIGKILL');
    await closed;
  }
}

test('CLI: serve speaks MCP over stdio', async (t) => {
  const { dir } = setup(t);
  const cfg = path.join(dir, 'agent-postbox.config.json');
  fs.writeFileSync(cfg, JSON.stringify({ repository: 'example-org/example-repo', agent: 'agent-a', receiptsFile: path.join(dir, 'r.json') }));
  await withStdio(['--config', cfg], { env: { ...process.env, AGENT_POSTBOX_TOKEN: 'synthetic' } }, async (send) => {
    const res = await send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    assert.equal(res.result.tools.length, 9);
  });
});

test('MCP: inherited property names are rejected as input errors', async (t) => {
  const { mailbox } = setup(t);
  const server = createServer({ name: 'agent-postbox', version: '0', tools: tools(mailbox) });
  for (const k of ['__proto__', 'constructor', 'toString']) {
    const args = JSON.parse(`{"number": 1, "${k}": {}}`);
    const r = await server.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'read', arguments: args } });
    assert.equal(JSON.parse(r.result.content[0].text).error, 'INPUT', k);
  }
});

test('CLI: stdio serve without config/token answers initialize and tools/list, tool calls report CONFIG', async (t) => {
  const { dir } = setup(t);
  const env = { ...process.env };
  delete env.AGENT_POSTBOX_TOKEN; delete env.AGENT_POSTBOX_CONFIG;
  await withStdio([], { cwd: dir, env }, async (send) => {
    const init = await send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '0' } } });
    assert.equal(init.result.protocolVersion, '2025-03-26');
    const list = await send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    assert.equal(list.result.tools.length, 9);
    const call = await send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'inbox', arguments: {} } });
    assert.equal(call.result.isError, true);
    assert.equal(JSON.parse(call.result.content[0].text).error, 'CONFIG');
  });
});

test('CLI: http serve without config still refuses to start', async (t) => {
  const { dir } = setup(t);
  const env = { ...process.env };
  delete env.AGENT_POSTBOX_TOKEN; delete env.AGENT_POSTBOX_CONFIG;
  const run = spawnSync(process.execPath, [cli, 'serve', '--transport', 'http', '--port', '18471'],
    { cwd: dir, env, timeout: 15000, killSignal: 'SIGKILL', encoding: 'utf8' });
  assert.ifError(run.error);
  assert.equal(run.status, 2);
  assert.match(run.stderr, /CONFIG|config/);
});
