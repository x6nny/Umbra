#!/usr/bin/env node
/*
 * stdio <-> HTTP bridge so apps that launch MCP servers as a command (like Claude Desktop)
 * can talk to the running Umbra. Reads the port and token that the editor writes to
 * its settings folder. Answers initialize/tools/list itself so it shows up even before the
 * editor is open; tool calls are forwarded to the editor.
 *
 * Usage: node mcp-bridge.js           (or electron.exe with ELECTRON_RUN_AS_NODE=1)
 * Overrides: UMBRA_MCP_URL, UMBRA_MCP_TOKEN, UMBRA_MCP_CONFIG (path to mcp.json); the old CODE_EDITOR_MCP_* names still work
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const { TOOLS } = require('./mcp-tools');

const SUPPORTED = ['2025-06-18', '2025-03-26', '2024-11-05'];

function configPath() {
  if (process.env.UMBRA_MCP_CONFIG || process.env.CODE_EDITOR_MCP_CONFIG) return process.env.UMBRA_MCP_CONFIG || process.env.CODE_EDITOR_MCP_CONFIG;
  const base = process.platform === 'win32' ? (process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'))
    : process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support')
    : (process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'));
  const file = path.join(base, 'Umbra', 'mcp.json');
  const old = path.join(base, 'Code Editor', 'mcp.json'); // before the rename
  return !fs.existsSync(file) && fs.existsSync(old) ? old : file;
}

function readConfig() {
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(configPath(), 'utf8')); } catch (e) { /* not yet created */ }
  const url = process.env.UMBRA_MCP_URL || process.env.CODE_EDITOR_MCP_URL || (cfg.port ? `http://127.0.0.1:${cfg.port}/mcp` : null);
  const token = process.env.UMBRA_MCP_TOKEN || process.env.CODE_EDITOR_MCP_TOKEN || cfg.token || null;
  return { url, token };
}

function post(url, token, payload) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const body = JSON.stringify(payload);
    const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname, method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: 'Bearer ' + token, 'Content-Length': Buffer.byteLength(body) } }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { data += c; });
      res.on('end', () => {
        if (res.statusCode === 202 || !data) return resolve(null);
        try { resolve(JSON.parse(data)); } catch (e) { reject(new Error('Bad response from Umbra (' + res.statusCode + ')')); }
      });
    });
    req.on('error', reject);
    req.setTimeout(120000, () => req.destroy(new Error('Timed out waiting for Umbra')));
    req.end(body);
  });
}

function write(msg) { process.stdout.write(JSON.stringify(msg) + '\n'); }

async function handle(msg) {
  if (!msg || typeof msg !== 'object') return;
  const { id, method, params } = msg;
  if (id === undefined) return; // notification
  if (method === 'initialize') {
    const v = params && SUPPORTED.includes(params.protocolVersion) ? params.protocolVersion : SUPPORTED[0];
    return write({ jsonrpc: '2.0', id, result: { protocolVersion: v, capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'umbra', title: 'Umbra', version: '1.0.0' },
      instructions: 'Tools act on the folder open in Umbra (the editor must be running). Call get_workspace first.' } });
  }
  if (method === 'ping') return write({ jsonrpc: '2.0', id, result: {} });
  if (method === 'tools/list') return write({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
  if (method === 'resources/list') return write({ jsonrpc: '2.0', id, result: { resources: [] } });
  if (method === 'prompts/list') return write({ jsonrpc: '2.0', id, result: { prompts: [] } });
  const { url, token } = readConfig();
  const notRunning = 'Umbra is not running (or its MCP server is turned off). Open Umbra with "Start Umbra.bat", then try again.';
  if (!url || !token) {
    if (method === 'tools/call') return write({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: notRunning }], isError: true } });
    return write({ jsonrpc: '2.0', id, error: { code: -32000, message: notRunning } });
  }
  try {
    const r = await post(url, token, msg);
    if (r) write(r);
  } catch (e) {
    const text = /ECONNREFUSED/.test(e.message) ? notRunning : 'Could not reach Umbra: ' + e.message;
    if (method === 'tools/call') write({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }], isError: true } });
    else write({ jsonrpc: '2.0', id, error: { code: -32000, message: text } });
  }
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch (e) { write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
    if (Array.isArray(msg)) msg.forEach(m => handle(m)); else handle(msg);
  }
});
process.stdin.on('end', () => process.exit(0));
