/*
 * MCP server (Streamable HTTP, JSON responses) for Umbra.
 * Listens on 127.0.0.1 only and requires a bearer token.
 */
const http = require('http');
const { TOOLS } = require('./mcp-tools');

const SUPPORTED = ['2025-06-18', '2025-03-26', '2024-11-05'];
const SERVER_INFO = { name: 'umbra', title: 'Umbra', version: '1.0.0' };
const INSTRUCTIONS = 'Umbra is a Roblox code editor (Luau and roblox-ts). These tools act on the folder currently open in the editor. ' +
  'Paths are relative to that folder and use forward slashes. Call get_workspace first. Prefer edit_file for small changes. ' +
  'Rojo naming: name.server.luau = Script, name.client.luau = LocalScript, name.luau = ModuleScript, init.luau makes a folder a script.';

function createMcpServer({ getToken, callTool, onActivity, log }) {
  let server = null;
  let port = null;

  function rpcError(id, code, message) { return { jsonrpc: '2.0', id: id == null ? null : id, error: { code, message } }; }

  async function handleMessage(msg) {
    if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      return msg && msg.id != null ? rpcError(msg.id, -32600, 'Invalid request') : null;
    }
    const isNotification = msg.id === undefined;
    if (isNotification) return null;
    const { id, method, params } = msg;
    try {
      switch (method) {
        case 'initialize': {
          const requested = params && params.protocolVersion;
          const protocolVersion = SUPPORTED.includes(requested) ? requested : SUPPORTED[0];
          if (onActivity) onActivity({ type: 'connect', client: params && params.clientInfo });
          return { jsonrpc: '2.0', id, result: { protocolVersion, capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO, instructions: INSTRUCTIONS } };
        }
        case 'ping': return { jsonrpc: '2.0', id, result: {} };
        case 'tools/list': return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
        case 'tools/call': {
          const name = params && params.name;
          const tool = TOOLS.find(t => t.name === name);
          if (!tool) return rpcError(id, -32602, 'Unknown tool: ' + name);
          const args = (params && params.arguments) || {};
          for (const r of tool.inputSchema.required || []) {
            if (args[r] === undefined) return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: `Missing required argument "${r}".` }], isError: true } };
          }
          if (onActivity) onActivity({ type: 'call', tool: name });
          try {
            const out = await callTool(name, args);
            const text = typeof out === 'string' ? out : JSON.stringify(out, null, 2);
            return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }], isError: false } };
          } catch (e) {
            return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'Error: ' + ((e && e.message) || String(e)) }], isError: true } };
          }
        }
        case 'resources/list': return { jsonrpc: '2.0', id, result: { resources: [] } };
        case 'prompts/list': return { jsonrpc: '2.0', id, result: { prompts: [] } };
        default: return rpcError(id, -32601, 'Method not found: ' + method);
      }
    } catch (e) {
      return rpcError(id, -32603, (e && e.message) || 'Internal error');
    }
  }

  function send(res, status, body, headers) {
    const h = Object.assign({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, headers || {});
    res.writeHead(status, h);
    res.end(body == null ? '' : typeof body === 'string' ? body : JSON.stringify(body));
  }

  function originOk(req) {
    const o = req.headers.origin;
    if (!o || o === 'null') return true;
    return /^(https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?|vscode-webview:\/\/.*)$/i.test(o);
  }

  async function onRequest(req, res) {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname !== '/mcp') {
      if (url.pathname === '/' || url.pathname === '/health') return send(res, 200, { name: 'umbra-mcp', ok: true });
      return send(res, 404, { error: 'Not found' });
    }
    if (!originOk(req)) return send(res, 403, { error: 'Forbidden origin' });
    const auth = req.headers.authorization || '';
    const token = getToken();
    if (!token || auth !== 'Bearer ' + token) return send(res, 401, rpcError(null, -32001, 'Unauthorized: missing or wrong token. Copy the setup command from Umbra → Settings → AI (MCP).'), { 'WWW-Authenticate': 'Bearer' });
    if (req.method === 'GET') return send(res, 405, { error: 'This server does not offer an SSE stream.' }, { Allow: 'POST' });
    if (req.method === 'DELETE') return send(res, 200, {});
    if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' }, { Allow: 'POST' });
    let body = '';
    req.setEncoding('utf8');
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 20 * 1024 * 1024) return send(res, 413, rpcError(null, -32600, 'Request too large'));
    }
    let msg;
    try { msg = JSON.parse(body); } catch (e) { return send(res, 400, rpcError(null, -32700, 'Parse error')); }
    if (Array.isArray(msg)) {
      const results = (await Promise.all(msg.map(handleMessage))).filter(Boolean);
      return results.length ? send(res, 200, results) : send(res, 202, null);
    }
    const r = await handleMessage(msg);
    if (!r) return send(res, 202, null);
    return send(res, 200, r);
  }

  return {
    handleMessage,
    async start(p) {
      await this.stop();
      return new Promise((resolve, reject) => {
        const s = http.createServer((req, res) => { onRequest(req, res).catch(e => { try { send(res, 500, rpcError(null, -32603, e.message)); } catch (x) { /* */ } }); });
        s.once('error', (e) => { reject(e); });
        s.listen(p, '127.0.0.1', () => { server = s; port = p; if (log) log('MCP server listening on http://127.0.0.1:' + p + '/mcp'); resolve(p); });
      });
    },
    async stop() {
      if (!server) return;
      const s = server; server = null; port = null;
      await new Promise(r => s.close(() => r()));
    },
    get port() { return port; },
    get running() { return !!server; }
  };
}

module.exports = { createMcpServer, TOOLS };
