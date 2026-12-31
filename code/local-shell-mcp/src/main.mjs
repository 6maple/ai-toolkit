import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { parseArgs } from 'node:util';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { OAuthProvider } from './oauth.mjs';
import { JobManager, createMcpServer } from './tools.mjs';
import { getDefaultSkillDirs, isDirectLoopbackSkillRequest, scanLocalSkills } from './local-skills.mjs';

const VERSION = '1.0.0';
const DEFAULT_PUBLIC_PATH = '/local-shell-mcp';
const MAX_MCP_BODY = 8 * 1024 * 1024;
const SHELL_TOOLS = ['wsh', 'wjob', 'wstop'];
const FOR_WEB_TOOLS = [...SHELL_TOOLS, 'read', 'write', 'edit', 'read_image'];
const FUNNEL_RESTART_DELAYS_MS = [2000, 5000, 15000, 30000, 60000];
const FUNNEL_STABLE_MS = 60000;

const USAGE = `Usage:
  node local-shell-mcp.mjs --public-base-url <https://host> [options]
  node local-shell-mcp.mjs --public-host <host> [options]

Options:
  --public-base-url <url>   Public origin used in OAuth metadata (e.g. https://maplepc.example.ts.net)
  --public-host <host>      Shorthand for https://<host>
  --public-path <path>      MCP endpoint path (default ${DEFAULT_PUBLIC_PATH})
  --for-web-path <path>     Enable the full file-tools MCP endpoint at this path
  --web-only                Disable --public-path shell-only endpoint (requires --for-web-path)
  --port <port>             Local loopback port (default 38475)
  --bind <address>          Loopback bind address (default 127.0.0.1)
  --state-dir <dir>         OAuth/audit state directory (default per-user local app data)
  --sync-wait-ms <ms>       How long wsh/wjob wait before returning a job (default 45000)
  --funnel                  Also run "tailscale funnel --https=<port> http://127.0.0.1:<port>"
  --tailscale <path>        Tailscale executable for --funnel
  --debug                   Log per-request and protocol diagnostics to stderr
  --help                    Show this help
  --version                 Show version
`;

function defaultStateDir() {
  if (process.env.LOCAL_SHELL_MCP_STATE_DIR) return path.resolve(process.env.LOCAL_SHELL_MCP_STATE_DIR);
  if (process.platform === 'win32') return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'local-shell-mcp');
  return path.join(os.homedir(), '.local', 'share', 'local-shell-mcp');
}

function isLoopbackHostname(hostname) {
  const h = String(hostname || '').toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]';
}

function isLoopbackAddress(address) {
  return ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(String(address || ''));
}

function parsePositiveInt(value, name) {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} must be a positive integer`);
  return n;
}

function parsePort(value) {
  const n = parsePositiveInt(value, 'port');
  if (n > 65535) throw new Error('port must be between 1 and 65535');
  return n;
}

function normalizePublicBase(raw) {
  if (!raw) throw new Error('Specify --public-base-url or --public-host');
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw new Error('public base URL is invalid');
  }
  if (u.search || u.hash) throw new Error('public base URL must not contain a query or fragment');
  if (u.pathname && u.pathname !== '/') throw new Error('public base URL must be an origin, not a path; use --public-path');
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLoopbackHostname(u.hostname))) {
    throw new Error('public base URL must use HTTPS (HTTP is allowed only for loopback tests)');
  }
  return u.origin;
}

function normalizePublicPath(raw) {
  let value = String(raw || DEFAULT_PUBLIC_PATH).trim();
  if (!value.startsWith('/')) value = `/${value}`;
  value = value.replace(/\/+$/, '');
  if (!value) value = '/';
  if (value === '/') throw new Error('public path must not be /');
  if (!/^\/[A-Za-z0-9._~\/-]+$/.test(value)) throw new Error('public path contains unsupported characters');
  return value;
}

function makeAllowedHosts(publicBase) {
  const u = new URL(publicBase);
  const hosts = new Set();
  const add = (host) => hosts.add(host.toLowerCase());
  add(u.host);
  if (u.protocol === 'https:' && !u.port) add(`${u.hostname}:443`);
  if (u.protocol === 'http:' && !u.port) add(`${u.hostname}:80`);
  if (isLoopbackHostname(u.hostname)) {
    const portPart = u.port ? `:${u.port}` : '';
    for (const host of ['localhost', '127.0.0.1', '[::1]']) add(`${host}${portPart}`);
  }
  return hosts;
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let total = 0;
    let tooLarge = false;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > limit) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) {
        const error = new Error('Request body is too large');
        error.status = 413;
        reject(error);
        return;
      }
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', reject);
  });
}

function getBearerToken(req) {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : null;
}

function writeJson(res, status, value, extraHeaders = {}) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function writeText(res, status, body, extraHeaders = {}) {
  const text = `${body}\n`;
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(text);
}

async function main() {
  const { values } = parseArgs({
    options: {
      'public-base-url': { type: 'string' },
      'public-host': { type: 'string' },
      'public-path': { type: 'string', default: DEFAULT_PUBLIC_PATH },
      'for-web-path': { type: 'string' },
      'web-only': { type: 'boolean', default: false },
      port: { type: 'string', default: '38475' },
      bind: { type: 'string', default: '127.0.0.1' },
      'state-dir': { type: 'string' },
      'sync-wait-ms': { type: 'string', default: '45000' },
      funnel: { type: 'boolean', default: false },
      tailscale: { type: 'string' },
      debug: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
      version: { type: 'boolean', default: false },
    },
    allowPositionals: false,
    strict: true,
  });

  if (values.help) {
    process.stdout.write(USAGE);
    return;
  }
  if (values.version) {
    process.stdout.write(`${VERSION}\n`);
    return;
  }

  const publicBase = normalizePublicBase(
    values['public-base-url']
      || process.env.LOCAL_SHELL_MCP_PUBLIC_BASE_URL
      || (values['public-host'] || process.env.LOCAL_SHELL_MCP_PUBLIC_HOST
        ? `https://${values['public-host'] || process.env.LOCAL_SHELL_MCP_PUBLIC_HOST}`
        : ''),
  );
  const publicPath = normalizePublicPath(values['public-path']);
  const rawForWebPath = values['for-web-path'] || process.env.LOCAL_SHELL_MCP_FOR_WEB_PATH || '';
  const forWebPath = String(rawForWebPath).trim() ? normalizePublicPath(rawForWebPath) : null;
  const webOnly = Boolean(values['web-only'] || /^(1|true|yes)$/i.test(String(process.env.LOCAL_SHELL_MCP_WEB_ONLY || '')));
  if (webOnly && !forWebPath) {
    throw new Error('--web-only requires --for-web-path');
  }
  if (forWebPath) {
    if (forWebPath === publicPath) throw new Error('for-web-path must differ from public-path');
    if (
      forWebPath === '/healthz'
      || forWebPath === '/register'
      || forWebPath === '/authorize'
      || forWebPath === '/token'
      || forWebPath === '/oauth'
      || forWebPath.startsWith('/oauth/')
      || forWebPath === '/.well-known'
      || forWebPath.startsWith('/.well-known/')
    ) {
      throw new Error('for-web-path uses a reserved path');
    }
  }
  const port = parsePort(values.port);
  const bind = String(values.bind || '127.0.0.1');
  if (!['127.0.0.1', '::1'].includes(bind)) throw new Error('bind must be 127.0.0.1 or ::1');
  const stateDir = path.resolve(values['state-dir'] || defaultStateDir());
  const syncWaitMs = parsePositiveInt(values['sync-wait-ms'], 'sync-wait-ms');
  const debug = Boolean(values.debug);
  const useFunnel = Boolean(values.funnel);

  if (useFunnel) {
    const base = new URL(publicBase);
    if (base.protocol !== 'https:') throw new Error('--funnel requires an https public base URL');
    const funnelPort = base.port || '443';
    if (!['443', '8443', '10000'].includes(funnelPort)) {
      throw new Error('Tailscale Funnel can only publish ports 443, 8443, or 10000');
    }
  }

  const logTimestamp = () => new Date().toISOString();
  const logError = (...args) => console.error(logTimestamp(), ...args);
  const logger = {
    error: logError,
    warn: logError,
    debug: debug ? (...args) => console.error(logTimestamp(), '[debug]', ...args) : () => {},
  };

  const provider = webOnly
    ? null
    : new OAuthProvider({ publicBase, mcpPath: publicPath, stateDir, logger });
  const forWebProvider = forWebPath
    ? new OAuthProvider({
        publicBase,
        mcpPath: forWebPath,
        stateDir,
        logger,
        issuerPath: forWebPath,
        stateFile: 'state-for-web.json',
        fileAccess: true,
      })
    : null;
  const manager = new JobManager({ stateDir, logger, syncWaitMs });
  const allowedHosts = makeAllowedHosts(publicBase);
  const challenge = provider
    ? `Bearer realm="local-shell-mcp", resource_metadata="${provider.prmUrl}"`
    : null;
  const forWebChallenge = forWebProvider
    ? `Bearer realm="local-shell-mcp", resource_metadata="${forWebProvider.prmUrl}"`
    : null;

  let funnelChild = null;
  let funnelRestartTimer = null;
  let funnelRestartAttempt = 0;
  let funnelStartedAt = 0;
  let shuttingDown = false;
  const funnelPort = useFunnel ? (new URL(publicBase).port || '443') : null;

  function findFunnelTailscale() {
    return values.tailscale
      || process.env.LOCAL_SHELL_MCP_TAILSCALE
      || (process.platform === 'win32' && fs.existsSync('C:\\Program Files\\Tailscale\\tailscale.exe')
        ? 'C:\\Program Files\\Tailscale\\tailscale.exe'
        : 'tailscale');
  }

  function scheduleFunnelRestart(reason) {
    if (shuttingDown || funnelRestartTimer) return;
    if (funnelStartedAt && Date.now() - funnelStartedAt >= FUNNEL_STABLE_MS) {
      funnelRestartAttempt = 0;
    }
    const delay = FUNNEL_RESTART_DELAYS_MS[Math.min(funnelRestartAttempt, FUNNEL_RESTART_DELAYS_MS.length - 1)];
    funnelRestartAttempt += 1;
    logger.warn(`[local-shell-mcp] Funnel ${reason}; restarting in ${Math.ceil(delay / 1000)}s (attempt ${funnelRestartAttempt})`);
    funnelRestartTimer = setTimeout(() => {
      funnelRestartTimer = null;
      startFunnel();
    }, delay);
    funnelRestartTimer.unref?.();
  }

  function startFunnel() {
    if (!useFunnel || shuttingDown || funnelChild) return;
    let child;
    try {
      child = spawn(findFunnelTailscale(), ['funnel', `--https=${funnelPort}`, `http://127.0.0.1:${port}`], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      logger.error(`[local-shell-mcp] Funnel failed to start: ${error.message}`);
      funnelStartedAt = 0;
      scheduleFunnelRestart('failed to start');
      return;
    }
    funnelChild = child;
    funnelStartedAt = Date.now();
    let failed = false;
    child.stdout.on('data', (chunk) => process.stdout.write(chunk));
    child.stderr.on('data', (chunk) => process.stderr.write(chunk));
    child.on('error', (error) => {
      logger.error(`[local-shell-mcp] Funnel failed to start: ${error.message}`);
      if (failed) return;
      failed = true;
      if (funnelChild === child) funnelChild = null;
      scheduleFunnelRestart('failed to start');
    });
    child.on('exit', (code, signal) => {
      logger.error(`[local-shell-mcp] Funnel process exited: code=${code} signal=${signal}`);
      if (failed) return;
      failed = true;
      if (funnelChild === child) funnelChild = null;
      scheduleFunnelRestart('exited');
    });
  }

  async function handleMcp(req, res, authProvider, challengeHeader, includeFileTools) {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { Allow: 'HEAD, POST, OPTIONS', 'Cache-Control': 'no-store' });
      res.end();
      return;
    }

    const token = getBearerToken(req);
    const authInfo = token ? authProvider.verifyAccessToken(token) : null;
    if (!authInfo) {
      const body = { error: 'invalid_token', error_description: 'Authentication required' };
      if (token) logger.warn(`[mcp] access token rejected method=${req.method} endpoint=${authProvider.mcpUrl}`);
      else if (debug) logger.debug(`[mcp] unauthorized method=${req.method}`);
      writeJson(res, 401, body, { 'WWW-Authenticate': challengeHeader });
      return;
    }
    req.auth = authInfo;
    if (debug) logger.debug(`[mcp] authenticated client=${authInfo.clientId} scopes=${authInfo.scopes.join(' ')}`);

    if (req.method === 'HEAD') {
      res.writeHead(200, { Allow: 'HEAD, POST, OPTIONS', 'Content-Type': 'application/json', 'Content-Length': '0', 'Cache-Control': 'no-store' });
      res.end();
      return;
    }
    if (req.method === 'GET') {
      res.writeHead(405, { Allow: 'HEAD, POST, OPTIONS', 'Cache-Control': 'no-store' });
      res.end();
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'HEAD, POST, OPTIONS', 'Cache-Control': 'no-store' });
      res.end();
      return;
    }

    let text;
    try {
      text = await readBody(req, MAX_MCP_BODY);
    } catch (error) {
      if (error?.status === 413) {
        writeText(res, 413, 'Request body too large');
        return;
      }
      throw error;
    }
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      writeText(res, 400, 'Request body is not valid JSON');
      return;
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      writeText(res, 400, 'Request body must be a JSON-RPC object');
      return;
    }
    if (debug) {
      logger.debug(`[mcp] rpc method=${typeof body.method === 'string' ? body.method : '-'} id=${body.id ?? '-'}${body.method === 'tools/call' ? ` tool=${body.params?.name ?? '-'}` : ''}`);
    }

    const mcpServer = createMcpServer(manager, authInfo, { includeFileTools });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    transport.onerror = (error) => logger.error(`[mcp] transport error: ${error?.message ?? error}`);
    res.on('close', () => {
      void mcpServer.close().catch(() => {});
    });
    try {
      await mcpServer.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (error) {
      logger.error(`[mcp] request failed: ${error?.stack || error}`);
      if (!res.headersSent) writeText(res, 500, 'Internal Server Error');
      else res.end();
    }
  }

  const server = http.createServer(async (req, res) => {
    let url;
    try {
      url = new URL(req.url || '/', 'http://localhost');
    } catch {
      writeText(res, 400, 'Bad Request');
      return;
    }

    if (debug) {
      const auth = req.headers.authorization ? 'bearer' : 'none';
      res.on('finish', () => {
        logger.debug(`[http] ${req.method} ${url.pathname} -> ${res.statusCode} host=${req.headers.host || '-'} ua=${req.headers['user-agent'] || '-'} xff=${req.headers['x-forwarded-for'] || '-'} auth=${auth}`);
      });
      if (url.pathname === publicPath || (forWebPath && url.pathname === forWebPath)) {
        logger.debug(`[mcp] request method=${req.method} ua=${req.headers['user-agent'] || '-'} accept=${req.headers.accept || '-'} ct=${req.headers['content-type'] || '-'} version=${req.headers['mcp-protocol-version'] || '-'} origin=${req.headers.origin || '-'} xff=${req.headers['x-forwarded-for'] || '-'}`);
      }
    }

    try {
      if (!isLoopbackAddress(req.socket.remoteAddress)) {
        writeText(res, 403, 'Forbidden');
        return;
      }

      if (url.pathname === '/local-skills') {
        if (!isDirectLoopbackSkillRequest(req, port)) {
          writeText(res, 403, 'Forbidden');
          return;
        }
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          writeText(res, 405, 'Method Not Allowed', { Allow: 'GET, HEAD' });
          return;
        }
        const dirs = getDefaultSkillDirs();
        const skills = scanLocalSkills(dirs);
        if (req.method === 'HEAD') {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': '0', 'Cache-Control': 'no-store' });
          res.end();
          return;
        }
        writeJson(res, 200, { ok: true, dirs, skills });
        return;
      }

      const host = String(req.headers.host || '').toLowerCase();
      if (!allowedHosts.has(host)) {
        writeText(res, 403, 'Forbidden host');
        return;
      }

      if (provider && await provider.handle(req, res, url)) return;
      if (forWebProvider && await forWebProvider.handle(req, res, url)) return;

      if (url.pathname === '/healthz') {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          writeText(res, 405, 'Method Not Allowed', { Allow: 'GET, HEAD' });
          return;
        }
        const health = {
          ok: true,
          service: 'local-shell-mcp',
          oauth: true,
          web_only: webOnly,
          ...(provider ? { tools: SHELL_TOOLS } : {}),
        };
        if (forWebProvider) {
          health.for_web_url = forWebProvider.mcpUrl;
          health.for_web_tools = FOR_WEB_TOOLS;
        }
        const body = JSON.stringify(health);
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': Buffer.byteLength(body),
          'Cache-Control': 'no-store',
        });
        if (req.method === 'HEAD') res.end();
        else res.end(body);
        return;
      }

      if (provider && url.pathname === publicPath) {
        await handleMcp(req, res, provider, challenge, false);
        return;
      }

      if (forWebProvider && url.pathname === forWebPath) {
        await handleMcp(req, res, forWebProvider, forWebChallenge, true);
        return;
      }

      writeText(res, 404, 'Not Found');
    } catch (error) {
      logger.error(`[local-shell-mcp] request handling failed: ${error?.stack || error}`);
      if (!res.headersSent) writeText(res, 500, 'Internal Server Error');
      else res.end();
    }
  });

  server.requestTimeout = 30000;
  server.headersTimeout = 10000;
  server.keepAliveTimeout = 5000;

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, bind, resolve);
  });

  if (useFunnel) startFunnel();

  const activeOwnerProvider = provider ?? forWebProvider;
  const ready = {
    service: 'local-shell-mcp',
    ready: true,
    pid: process.pid,
    ...(provider ? { public_url: provider.mcpUrl, public_path: publicPath, tools: SHELL_TOOLS } : {}),
    public_base: publicBase,
    web_only: webOnly,
    port,
    bind,
    state_dir: stateDir,
    oauth: true,
    funnel: useFunnel,
    version: VERSION,
  };
  if (forWebProvider) {
    ready.for_web_url = forWebProvider.mcpUrl;
    ready.for_web_path = forWebPath;
    ready.for_web_tools = FOR_WEB_TOOLS;
  }
  console.log(JSON.stringify(ready));
  console.log(`[local-shell-mcp] owner approval code: ${activeOwnerProvider.ownerCode}`);
  console.log(`[local-shell-mcp] owner code file: ${activeOwnerProvider.ownerPath}`);

  const shutdown = (reason) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.warn(`[local-shell-mcp] shutting down (${reason})`);
    if (funnelRestartTimer) {
      clearTimeout(funnelRestartTimer);
      funnelRestartTimer = null;
    }
    manager.killAll();
    if (funnelChild && !funnelChild.killed) {
      try {
        funnelChild.kill();
      } catch {
        // ignore
      }
    }
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 500).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGHUP', () => shutdown('SIGHUP'));
}

main().catch((error) => {
  console.error(`[local-shell-mcp] startup failed: ${error?.stack || error}`);
  process.exit(1);
});
