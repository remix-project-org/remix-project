#!/usr/bin/env node
// Remix <-> Claude Code bridge.
//
// A stdio MCP server that Claude Code launches locally. It connects (outbound,
// over WebSocket) to the Remix API relay, which forwards tool calls to the
// user's open Remix IDE tab. It also acts as a Claude Code *channel*: chat
// messages typed in the Remix AI panel are pushed into the running Claude Code
// session, and Claude answers back with the `remix_reply` tool.
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { z } from 'zod';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListToolsRequestSchema, CallToolRequestSchema, ListPromptsRequestSchema, GetPromptRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const VERSION = '0.1.0';
const DEFAULT_URL = 'wss://tokens.staging.remix.live/mcp/ide/agent';
const RPC_TIMEOUT_MS = 190_000;

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
}

const TOKEN = arg('token') || process.env.REMIX_BRIDGE_TOKEN;
const URL_ = arg('url') || process.env.REMIX_BRIDGE_URL || DEFAULT_URL;
const ROOT = path.resolve(arg('root') || process.env.REMIX_BRIDGE_ROOT || process.cwd());
const log = (...a) => process.stderr.write(`[remix-bridge] ${a.join(' ')}\n`);

// Local-only behaviour; the Remix playbook itself is fetched from the IDE at startup.
const LOCAL_INSTRUCTIONS = [
  'Messages that arrive as <channel source="remix" chat_id="..."> were typed by the user in the Remix AI chat panel. Do the work, then ALWAYS answer with the remix_reply tool, passing the same chat_id; the user cannot see your terminal output. Use remix_reply with final=false for short progress updates on long tasks.',
  'remix_pull_workspace / remix_push_files copy files between the Remix workspace and the local directory when the user wants to use local tooling (git, forge, tests).',
].join(' ');
const PLAYBOOK_WAIT_MS = 4_000;

const INSTRUCTIONS = [
  "You are connected to the user's live Remix IDE browser tab through the Remix bridge.",
  'The Remix workspace lives in the browser, not on the local disk: use the Remix tools (file_*, directory_list, solidity_compile, deploy_contract, debug tools, etc.) to read, edit, compile, deploy, test and debug in it.',
  'Write files with file_write (or workspace_write_files for many). Every change is visible to the user immediately; deployments and transactions use the environment selected in Remix (Remix VM by default).',
  'After editing Solidity, compile and fix errors. Prefer small, verifiable steps. Risky actions (deploy, transactions, delete) may need approval in the Remix IDE.',
  'Messages that arrive as <channel source="remix" chat_id="..."> were typed by the user in the Remix AI chat panel. Do the work, then ALWAYS answer with the remix_reply tool, passing the same chat_id; the user cannot see your terminal output. Use remix_reply with final=false for short progress updates on long tasks.',
  'remix_pull_workspace / remix_push_files copy files between the Remix workspace and the local directory when the user wants to use local tooling (git, forge, tests).',
].join(' ');

// --------------------------------------------------------------------------
// Relay connection
// --------------------------------------------------------------------------
class Relay {
  constructor() {
    this.ws = null;
    this.pending = new Map();
    this.ide = { connected: false, count: 0 };
    this.userId = null;
    this.backoff = 1000;
    this.closed = false;
    this.onChat = () => {};
    this.onPermission = () => {};
    this.onCancel = () => {};
    this.onIdeChange = () => {};
    this.readyWaiters = [];
  }

  connect() {
    if (this.closed) return;
    const ws = new WebSocket(URL_, { headers: { authorization: `Bearer ${TOKEN}` } });
    this.ws = ws;
    ws.on('open', () => {
      this.backoff = 1000;
      ws.send(JSON.stringify({
        type: 'hello',
        info: { client: 'claude-code', version: VERSION, channels: true, cwd: ROOT, platform: process.platform },
      }));
    });
    ws.on('message', (data) => {
      let m;
      try { m = JSON.parse(String(data)); } catch { return; }
      this.handle(m);
    });
    ws.on('close', (code, reason) => {
      if (this.ws === ws) this.ws = null;
      this.failPending(new Error('The connection to Remix dropped while this call was running, so it may or may not have completed in the IDE. Check the IDE state (e.g. read the file) before retrying.'));
      if (code === 4401 || code === 4403) {
        log(`relay rejected the token (${code} ${reason}). Get a fresh one from Remix: AI panel > model picker > Claude Code.`);
        this.closed = true;
        return;
      }
      const wait = this.backoff;
      this.backoff = Math.min(this.backoff * 2, 30_000);
      setTimeout(() => this.connect(), wait);
    });
    ws.on('error', (e) => log('relay error:', e.message));
  }

  handle(m) {
    switch (m.type) {
    case 'ready':
      this.userId = m.userId;
      this.setIde(m.ide);
      log(`connected to Remix relay as user ${m.userId}; IDE ${this.ide.connected ? 'online' : 'offline'}`);
      this.readyWaiters.splice(0).forEach((r) => r());
      break;
    case 'ide':
      this.setIde(m.ide || m);
      break;
    case 'rpc_result': {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      clearTimeout(p.timer);
      if (m.error) p.reject(new Error(m.error.message || String(m.error)));
      else p.resolve(m.response);
      break;
    }
    case 'chat':
      this.onChat(m);
      break;
    case 'permission':
      this.onPermission(m);
      break;
    case 'cancel':
      this.onCancel(m);
      break;
    case 'error':
      log('relay:', m.message || m.error || JSON.stringify(m));
      break;
    }
  }

  setIde(ide) {
    const before = this.ide.connected;
    this.ide = ide || { connected: false, count: 0 };
    if (before !== this.ide.connected) this.onIdeChange(this.ide);
  }

  waitReady(ms = 5000) {
    if (this.userId && this.ws?.readyState === WebSocket.OPEN) return Promise.resolve();
    return new Promise((resolve) => {
      const t = setTimeout(resolve, ms);
      this.readyWaiters.push(() => { clearTimeout(t); resolve(); });
    });
  }

  send(msg) {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  async rpc(method, params) {
    // Rides out a short reconnect instead of failing the call
    await this.waitReady(10_000);
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Remix IDE did not answer ${method} in time`));
      }, RPC_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      if (!this.send({ type: 'rpc', id, message: { jsonrpc: '2.0', id, method, params } })) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new Error('Not connected to the Remix relay (check your network / token)'));
      }
    });
  }

  async callTool(name, args) {
    const res = await this.rpc('tools/call', { name, arguments: args || {} });
    if (res?.error) throw new Error(res.error.message || 'Remix tool error');
    return res?.result;
  }

  failPending(err) {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(err);
      this.pending.delete(id);
    }
  }
}

// --------------------------------------------------------------------------
// Local tools (handled here, not in the browser)
// --------------------------------------------------------------------------
const LOCAL_TOOLS = [
  {
    name: 'remix_reply',
    description: 'Send a message to the user in the Remix IDE AI chat panel. Required to answer messages that arrived through the Remix channel (pass their chat_id). Markdown is supported. Use final=false for interim progress updates.',
    inputSchema: {
      type: 'object',
      properties: {
        chat_id: { type: 'string', description: 'chat_id from the <channel> tag you are answering' },
        text: { type: 'string', description: 'Markdown message to show the user' },
        final: { type: 'boolean', description: 'false for a progress update, true (default) for the final answer' },
      },
      required: ['chat_id', 'text'],
    },
  },
  {
    name: 'remix_status',
    description: 'Show whether the Remix IDE tab is connected to this bridge and which local directory is used for workspace sync.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'remix_pull_workspace',
    description: 'Copy files from the current Remix IDE workspace to the local disk (under the bridge root directory) so local tools (git, forge, hardhat, editors) can use them.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Workspace folder to export (default: whole workspace)' },
        dest: { type: 'string', description: 'Local folder relative to the bridge root (default: ".")' },
      },
    },
  },
  {
    name: 'remix_push_files',
    description: 'Copy local files (relative to the bridge root) into the Remix IDE workspace, overwriting files with the same path.',
    inputSchema: {
      type: 'object',
      properties: {
        paths: { type: 'array', items: { type: 'string' }, description: 'Local files or folders to push' },
        prefix: { type: 'string', description: 'Folder in the Remix workspace to put them under (default: same relative path)' },
      },
      required: ['paths'],
    },
  },
];
const LOCAL_NAMES = new Set(LOCAL_TOOLS.map((t) => t.name));
const SKIP_DIRS = new Set(['node_modules', '.git', '.deps', 'artifacts', 'cache', 'out']);

function insideRoot(rel) {
  const abs = path.resolve(ROOT, rel || '.');
  if (abs !== ROOT && !abs.startsWith(ROOT + path.sep)) throw new Error(`Path escapes the bridge root: ${rel}`);
  return abs;
}

const text = (t, isError = false) => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError: true } : {}) });

function parseToolJson(result) {
  const t = result?.content?.find((c) => c.type === 'text')?.text;
  if (result?.isError) throw new Error(t || 'Remix tool failed');
  try { return JSON.parse(t); } catch { return t; }
}

async function walkLocal(abs, out) {
  const st = await fs.stat(abs);
  if (st.isFile()) { out.push(abs); return; }
  for (const e of await fs.readdir(abs, { withFileTypes: true })) {
    if (e.name.startsWith('.') && e.name !== '.prettierrc') continue;
    if (e.isDirectory() && SKIP_DIRS.has(e.name)) continue;
    await walkLocal(path.join(abs, e.name), out);
  }
}

async function runLocalTool(relay, name, args) {
  switch (name) {
  case 'remix_reply': {
    if (!args?.chat_id || typeof args.text !== 'string') return text('chat_id and text are required', true);
    const final = args.final !== false;
    const ok = relay.send({ type: final ? 'reply' : 'progress', chatId: String(args.chat_id), text: args.text, final });
    return ok ? text(final ? 'Delivered to the Remix chat.' : 'Progress shown in the Remix chat.') : text('Not connected to the Remix relay; message not delivered.', true);
  }
  case 'remix_status':
    return text(JSON.stringify({
      relay: relay.ws?.readyState === WebSocket.OPEN ? 'connected' : 'disconnected',
      relayUrl: URL_,
      userId: relay.userId,
      ide: relay.ide,
      localRoot: ROOT,
      bridgeVersion: VERSION,
    }, null, 2));
  case 'remix_pull_workspace': {
    const snap = parseToolJson(await relay.callTool('workspace_snapshot', { path: args?.path || '' }));
    const files = snap?.files || {};
    const destRoot = insideRoot(args?.dest || '.');
    let n = 0;
    for (const [p, content] of Object.entries(files)) {
      const abs = path.resolve(destRoot, p.replace(/^\/+/, ''));
      if (!abs.startsWith(destRoot + path.sep)) continue;
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, content);
      n++;
    }
    return text(`Pulled ${n} file(s) from Remix workspace "${snap?.workspace || ''}" into ${destRoot}${snap?.truncated ? ' (snapshot truncated: workspace too large, pull a sub-folder)' : ''}.`);
  }
  case 'remix_push_files': {
    const list = [];
    for (const p of args?.paths || []) await walkLocal(insideRoot(p), list);
    if (!list.length) return text('No files to push.', true);
    if (list.length > 200) return text(`Refusing to push ${list.length} files at once (max 200).`, true);
    const files = {};
    for (const abs of list) {
      const rel = path.relative(ROOT, abs).split(path.sep).join('/');
      files[args?.prefix ? `${args.prefix.replace(/\/+$/, '')}/${rel}` : rel] = await fs.readFile(abs, 'utf8');
    }
    const res = parseToolJson(await relay.callTool('workspace_write_files', { files }));
    return text(`Pushed ${Object.keys(files).length} file(s) into Remix: ${JSON.stringify(res?.written || Object.keys(files))}`);
  }
  }
  return text(`Unknown tool ${name}`, true);
}

// --------------------------------------------------------------------------
// MCP server (stdio, launched by Claude Code)
// --------------------------------------------------------------------------
async function main() {
  if (process.argv[2] === '--help' || process.argv[2] === '-h') {
    process.stdout.write(`remix-claude-bridge ${VERSION}\n\nUsage: REMIX_BRIDGE_TOKEN=rbt_... remix-claude-bridge [--url wss://...] [--root dir]\n\nRun it from Claude Code:\n  claude mcp add remix --env REMIX_BRIDGE_TOKEN=rbt_... -- npx -y @remix-project/claude-bridge\n  claude --dangerously-load-development-channels server:remix\n`);
    return;
  }
  if (!TOKEN || !TOKEN.startsWith('rbt_')) {
    log('REMIX_BRIDGE_TOKEN is missing or invalid. Copy it from Remix IDE: AI panel > model picker > Claude Code.');
    process.exit(2);
  }

  const relay = new Relay();
  relay.connect();
  const playbook = await Promise.race([
    relay.rpc('bridge/instructions', {}).then((r) => r?.result?.instructions).catch(() => null),
    new Promise((r) => setTimeout(() => r(null), PLAYBOOK_WAIT_MS)),
  ]);
  const server = new Server(
    { name: 'remix', version: VERSION },
    {
      capabilities: {
        tools: { listChanged: true },
        prompts: { listChanged: true },
        experimental: { 'claude/channel': {}, 'claude/channel/permission': {} },
      },
      instructions: typeof playbook === 'string' && playbook ? `${playbook}\n\n${LOCAL_INSTRUCTIONS}` : INSTRUCTIONS,
    },
  );

  server.setRequestHandler(ListPromptsRequestSchema, async () => {
    try {
      const res = await relay.rpc('prompts/list', {});
      return { prompts: res?.result?.prompts || [] };
    } catch {
      return { prompts: [] };
    }
  });

  server.setRequestHandler(GetPromptRequestSchema, async (req) => {
    const res = await relay.rpc('prompts/get', req.params);
    if (res?.error) throw new Error(res.error.message || 'Remix prompt error');
    return res.result;
  });

  let ideTools = [];
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    try {
      const res = await relay.rpc('tools/list', {});
      ideTools = (res?.result?.tools || []).filter((t) => !LOCAL_NAMES.has(t.name));
    } catch (e) {
      log('tools/list from IDE failed:', e.message);
    }
    return { tools: [...LOCAL_TOOLS, ...ideTools] };
  });

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const { name, arguments: args } = req.params;
    try {
      if (LOCAL_NAMES.has(name)) return await runLocalTool(relay, name, args);
      const res = await relay.rpc('tools/call', { name, arguments: args || {} });
      if (res?.error) return text(`Remix error: ${res.error.message}`, true);
      return res?.result ?? text('(no result)');
    } catch (e) {
      return text(`${e.message}${relay.ide.connected ? '' : ' (is the Remix IDE tab open and the Claude Code bridge enabled?)'}`, true);
    }
  });

  // Claude Code -> us: "Claude wants to run tool X, ask the user" (permission relay).
  server.setNotificationHandler(
    z.object({
      method: z.literal('notifications/claude/channel/permission_request'),
      params: z.object({
        request_id: z.string(),
        tool_name: z.string(),
        description: z.string().optional(),
        input_preview: z.string().optional(),
      }).passthrough(),
    }),
    async (n) => {
      relay.send({ type: 'permission_request', ...n.params });
    },
  );

  relay.onPermission = (m) => {
    server.notification({
      method: 'notifications/claude/channel/permission',
      params: { request_id: m.request_id, behavior: m.behavior === 'allow' ? 'allow' : 'deny' },
    }).catch((e) => log('permission notify failed:', e.message));
  };

  relay.onChat = (m) => {
    const meta = { chat_id: String(m.chatId) };
    for (const [k, v] of Object.entries(m.meta || {})) {
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && v != null) meta[k] = String(v).slice(0, 200);
    }
    server.notification({
      method: 'notifications/claude/channel',
      params: { content: m.text, meta },
    }).catch((e) => log('channel notify failed:', e.message));
  };

  relay.onCancel = (m) => {
    server.notification({
      method: 'notifications/claude/channel',
      params: { content: 'The user pressed Stop in Remix: stop working on this request and send a short remix_reply acknowledging it.', meta: { chat_id: String(m.chatId || ''), kind: 'cancel' } },
    }).catch(() => {});
  };

  relay.onIdeChange = (ide) => {
    log(`Remix IDE ${ide.connected ? 'connected' : 'disconnected'}`);
    server.sendToolListChanged().catch(() => {});
    server.sendPromptListChanged().catch(() => {});
  };

  const shutdown = () => { relay.closed = true; relay.ws?.close(); process.exit(0); };
  process.stdin.on('close', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  await server.connect(new StdioServerTransport());
  log(`ready (relay ${URL_}, root ${ROOT})`);
}

main().catch((e) => { log('fatal:', e.stack || e.message); process.exit(1); });
