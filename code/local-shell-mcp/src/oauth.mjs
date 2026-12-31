import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ACCESS_TTL_MS = 60 * 60 * 1000;
const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const CODE_TTL_MS = 5 * 60 * 1000;
const PENDING_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING = 128;
const MAX_CODES = 256;
const MAX_CLIENTS = 128;
const MAX_PENDING_ATTEMPTS = 5;
const REGISTER_WINDOW_MS = 60 * 60 * 1000;
const REGISTER_MAX = 30;
const MAX_ACTION_BODY = 64 * 1024;
const SCOPE = 'local-shell';
const GOOGLE_REDIRECT_HOST_PATTERN = /^oauth-redirect(?:-[a-z0-9]+)?\.googleusercontent\.com$/i;
const GOOGLE_USER_BOUND_REDIRECT_PATH_PATTERN = /^\/(r|a)\/user_bound_custom-mcp-[A-Za-z0-9._~-]+$/;

export class OAuthHttpError extends Error {
  constructor(status, code, description) {
    super(description);
    this.status = status;
    this.code = code;
    this.description = description;
  }
}

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest('hex');
}

function sha256Buffer(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest();
}

function safeEqualStrings(a, b) {
  return crypto.timingSafeEqual(sha256Buffer(a), sha256Buffer(b));
}

function safeEqualSecret(provided, storedHash) {
  try {
    const actual = Buffer.from(sha256Hex(provided), 'hex');
    const expected = Buffer.from(storedHash, 'hex');
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function htmlEscape(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function isLoopbackHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]';
}

function allowedRedirect(raw) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.hash) return false;
  const host = u.hostname.toLowerCase();
  if (u.protocol === 'https:' && host === 'gemini.google.com') return true;
  if (u.protocol === 'https:' && GOOGLE_REDIRECT_HOST_PATTERN.test(host)) return true;
  if ((u.protocol === 'https:' || u.protocol === 'http:') && isLoopbackHost(host)) return true;
  return false;
}

function googleUserBoundRedirectFamily(raw) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (
    u.protocol !== 'https:'
    || u.port
    || u.username
    || u.password
    || u.search
    || u.hash
    || !GOOGLE_REDIRECT_HOST_PATTERN.test(u.hostname)
  ) {
    return null;
  }
  const match = GOOGLE_USER_BOUND_REDIRECT_PATH_PATTERN.exec(u.pathname);
  return match ? match[1] : null;
}

function redirectMatches(requested, registered) {
  if (requested === registered) return true;
  const requestedFamily = googleUserBoundRedirectFamily(requested);
  if (requestedFamily && requestedFamily === googleUserBoundRedirectFamily(registered)) return true;
  try {
    const r = new URL(requested);
    const g = new URL(registered);
    if (isLoopbackHost(r.hostname) && isLoopbackHost(g.hostname)) {
      return r.protocol === g.protocol && r.hostname === g.hostname && r.pathname === g.pathname && r.search === g.search;
    }
  } catch {
    // fall through
  }
  return false;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readBody(req, limit = MAX_ACTION_BODY) {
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
        reject(new OAuthHttpError(413, 'invalid_request', 'Request body is too large'));
        return;
      }
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', reject);
  });
}

function parseFormOrJson(text, contentType) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return new URLSearchParams();
  if (String(contentType || '').toLowerCase().includes('application/json') || (!String(contentType || '').toLowerCase().includes('form') && trimmed.startsWith('{'))) {
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new OAuthHttpError(400, 'invalid_request', 'Request body is not valid JSON');
    }
    if (!isPlainObject(parsed)) throw new OAuthHttpError(400, 'invalid_request', 'Request body must be a JSON object');
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(parsed)) {
      if (value === undefined || value === null) continue;
      params.set(key, typeof value === 'string' ? value : JSON.stringify(value));
    }
    return params;
  }
  return new URLSearchParams(trimmed);
}

function parseBasicAuthorization(header) {
  const match = /^Basic\s+(.+)$/i.exec(String(header || '').trim());
  if (!match) return null;
  let raw;
  try {
    raw = Buffer.from(match[1], 'base64').toString('utf8');
  } catch {
    throw new OAuthHttpError(401, 'invalid_client', 'Malformed Basic authorization header');
  }
  const colon = raw.indexOf(':');
  if (colon < 0) throw new OAuthHttpError(401, 'invalid_client', 'Malformed Basic authorization header');
  let clientId = raw.slice(0, colon);
  let clientSecret = raw.slice(colon + 1);
  try {
    clientId = decodeURIComponent(clientId);
  } catch {
    // Some clients encode only the secret; keep the raw value.
  }
  try {
    clientSecret = decodeURIComponent(clientSecret);
  } catch {
    // Same as above.
  }
  return { clientId, clientSecret };
}

function sendJson(res, status, value, extraHeaders = {}) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function sendTextError(res, status, message) {
  const body = `${message}\n`;
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendHtmlError(res, status, title, message) {
  const body = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${htmlEscape(title)}</title><style>body{font-family:system-ui,sans-serif;max-width:42rem;margin:4rem auto;padding:0 1rem;line-height:1.6}h1{font-size:1.35rem}</style></head><body><h1>${htmlEscape(title)}</h1><p>${htmlEscape(message)}</p></body></html>`;
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function addCorsHeaders(res, methods) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', methods);
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, MCP-Protocol-Version');
}

export class OAuthProvider {
  constructor({ publicBase, mcpPath, stateDir, logger = console, issuerPath = '', stateFile = 'state.json', fileAccess = false }) {
    this.publicBase = String(publicBase).replace(/\/+$/, '');
    this.mcpPath = String(mcpPath || '/local-shell-mcp').startsWith('/') ? String(mcpPath || '/local-shell-mcp') : `/${mcpPath}`;
    this.mcpUrl = this.publicBase + this.mcpPath;
    this.prmUrl = `${this.publicBase}/.well-known/oauth-protected-resource${this.mcpPath}`;
    const trimmedIssuerPath = String(issuerPath || '').replace(/\/+$/, '');
    this.issuerPath = trimmedIssuerPath
      ? (trimmedIssuerPath.startsWith('/') ? trimmedIssuerPath : `/${trimmedIssuerPath}`)
      : '';
    this.issuer = `${this.publicBase}${this.issuerPath}`;
    this.allowedResources = new Set([this.mcpUrl, `${this.mcpUrl}/`, this.publicBase, `${this.publicBase}/`]);
    this.stateDir = stateDir;
    this.ownerPath = path.join(stateDir, 'owner.txt');
    this.statePath = path.join(stateDir, stateFile);
    this.registerPath = `${this.issuerPath}/register`;
    this.authorizePath = `${this.issuerPath}/authorize`;
    this.tokenPath = `${this.issuerPath}/token`;
    this.approvePath = `${this.issuerPath}/oauth/approve`;
    this.protectedResourcePaths = this.issuerPath
      ? [`/.well-known/oauth-protected-resource${this.mcpPath}`]
      : [
          '/.well-known/oauth-protected-resource',
          `/.well-known/oauth-protected-resource${this.mcpPath}`,
        ];
    this.authorizationServerMetadataPaths = this.issuerPath
      ? [
          `/.well-known/oauth-authorization-server${this.issuerPath}`,
          `${this.issuerPath}/.well-known/oauth-authorization-server`,
        ]
      : [
          '/.well-known/oauth-authorization-server',
          `/.well-known/oauth-authorization-server${this.mcpPath}`,
        ];
    this.fileAccess = Boolean(fileAccess);
    this.logger = logger;
    this.clients = new Map();
    this.access = new Map();
    this.refresh = new Map();
    this.pending = new Map();
    this.codes = new Map();
    this.approvalRedirects = new Map();
    this.registrationTimes = [];
    fs.mkdirSync(this.stateDir, { recursive: true, mode: 0o700 });
    this.ownerCode = this.loadOwnerCode();
    this.loadState();
  }

  loadOwnerCode() {
    let code = '';
    try {
      code = fs.readFileSync(this.ownerPath, 'utf8').trim();
    } catch {
      // create below
    }
    if (code.length < 8 || /\s/.test(code)) {
      code = crypto.randomBytes(8).toString('hex');
      fs.writeFileSync(this.ownerPath, `${code}\n`, { encoding: 'utf8', mode: 0o600 });
    }
    return code;
  }

  loadState() {
    if (!fs.existsSync(this.statePath)) return;
    try {
      const data = JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
      for (const client of data.clients ?? []) {
        if (client && typeof client.clientId === 'string') this.clients.set(client.clientId, client);
      }
      for (const token of data.access ?? []) {
        if (token && typeof token.hash === 'string') this.access.set(token.hash, token);
      }
      for (const token of data.refresh ?? []) {
        if (token && typeof token.hash === 'string') this.refresh.set(token.hash, token);
      }
      this.prune();
    } catch (error) {
      this.logger.error?.(`[local-shell-mcp] could not load OAuth state: ${error.message}`);
    }
  }

  saveState() {
    try {
      this.prune();
      const data = {
        version: 1,
        clients: [...this.clients.values()],
        access: [...this.access.values()],
        refresh: [...this.refresh.values()],
      };
      const tmp = `${this.statePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(data), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmp, this.statePath);
    } catch (error) {
      this.logger.error?.(`[local-shell-mcp] could not save OAuth state: ${error.message}`);
    }
  }

  prune() {
    const now = Date.now();
    for (const [key, item] of this.pending) if (item.expiresAt <= now) this.pending.delete(key);
    for (const [key, item] of this.codes) if (item.expiresAt <= now) this.codes.delete(key);
    for (const [key, item] of this.approvalRedirects) if (item.expiresAt <= now) this.approvalRedirects.delete(key);
    for (const [key, item] of this.access) if (item.expiresAt <= now) this.access.delete(key);
    for (const [key, item] of this.refresh) if (item.expiresAt <= now) this.refresh.delete(key);
  }

  getClient(clientId) {
    return this.clients.get(clientId);
  }

  allowRegistration() {
    const now = Date.now();
    this.registrationTimes = this.registrationTimes.filter((stamp) => now - stamp < REGISTER_WINDOW_MS);
    if (this.registrationTimes.length >= REGISTER_MAX) {
      throw new OAuthHttpError(429, 'temporarily_unavailable', 'Too many client registrations; try again later');
    }
    this.registrationTimes.push(now);
  }

  registerClient(metadata) {
    if (!isPlainObject(metadata)) throw new OAuthHttpError(400, 'invalid_client_metadata', 'Registration body must be a JSON object');
    const redirects = metadata.redirect_uris;
    if (!Array.isArray(redirects) || redirects.length === 0 || redirects.length > 20) {
      throw new OAuthHttpError(400, 'invalid_redirect_uri', 'redirect_uris must be a non-empty array');
    }
    const uniqueRedirects = [];
    for (const value of redirects) {
      if (typeof value !== 'string' || !allowedRedirect(value)) {
        throw new OAuthHttpError(400, 'invalid_redirect_uri', `Redirect URI is not allowed: ${String(value)}`);
      }
      if (!uniqueRedirects.includes(value)) uniqueRedirects.push(value);
    }
    const requestedMethod = metadata.token_endpoint_auth_method || 'client_secret_post';
    if (!['none', 'client_secret_post', 'client_secret_basic'].includes(requestedMethod)) {
      throw new OAuthHttpError(400, 'invalid_client_metadata', 'Unsupported token_endpoint_auth_method');
    }
    const method = requestedMethod;
    const requestedGrants = Array.isArray(metadata.grant_types)
      ? metadata.grant_types.filter((value) => typeof value === 'string')
      : [];
    const requestedResponses = Array.isArray(metadata.response_types)
      ? metadata.response_types.filter((value) => typeof value === 'string')
      : [];
    const requestedScope = typeof metadata.scope === 'string' && metadata.scope.trim()
      ? metadata.scope.trim().slice(0, 300)
      : '';
    const requestedName = typeof metadata.client_name === 'string' && metadata.client_name.trim()
      ? metadata.client_name.trim().slice(0, 120)
      : '';
    this.logger.debug?.(`[oauth] registration request name=${requestedName || '-'} method=${method} redirects=${uniqueRedirects.length} grants=${requestedGrants.join(',') || '-'} responses=${requestedResponses.join(',') || '-'} scope=${requestedScope || '-'}`);
    if (this.clients.size >= MAX_CLIENTS) {
      throw new OAuthHttpError(503, 'temporarily_unavailable', 'Client registration limit reached');
    }
    this.allowRegistration();
    const clientId = `c_${crypto.randomBytes(16).toString('base64url')}`;
    const secret = method === 'none' ? null : crypto.randomBytes(32).toString('base64url');
    const clientName = requestedName || 'MCP client';
    const client = {
      clientId,
      clientName,
      redirectUris: uniqueRedirects,
      authMethod: method,
      secretHash: secret ? sha256Hex(secret) : null,
      issuedAt: Math.floor(Date.now() / 1000),
    };
    this.clients.set(clientId, client);
    this.saveState();
    this.logger.debug?.(`[oauth] registered client ${clientId} method=${method} secret=${secret ? 'issued' : 'none'}`);
    const grantTypes = requestedGrants.length ? [...new Set(requestedGrants)] : ['authorization_code', 'refresh_token'];
    const responseTypes = requestedResponses.length ? [...new Set(requestedResponses)] : ['code'];
    const body = {
      client_id: clientId,
      redirect_uris: uniqueRedirects,
      token_endpoint_auth_method: method,
      grant_types: grantTypes,
      response_types: responseTypes,
      client_id_issued_at: client.issuedAt,
    };
    if (requestedName) body.client_name = requestedName;
    if (requestedScope) body.scope = requestedScope;
    if (secret) {
      body.client_secret = secret;
      body.client_secret_expires_at = 0;
    }
    return body;
  }

  verifyClientCredential(client, provided) {
    if (!client) return false;
    if (client.authMethod === 'none') return true;
    if (!provided || !client.secretHash) return false;
    return safeEqualSecret(provided, client.secretHash);
  }

  validateAuthorizeParams(params) {
    const clientId = params.get('client_id') || '';
    const client = this.clients.get(clientId);
    if (!client) throw new OAuthHttpError(400, 'invalid_client', 'Unknown client_id');
    let redirectUri = params.get('redirect_uri') || '';
    if (!redirectUri) {
      if (client.redirectUris.length === 1) redirectUri = client.redirectUris[0];
      else throw new OAuthHttpError(400, 'invalid_request', 'redirect_uri is required');
    }
    if (!client.redirectUris.some((registered) => redirectMatches(redirectUri, registered))) {
      throw new OAuthHttpError(400, 'invalid_request', 'redirect_uri is not registered for this client');
    }
    const codeChallenge = params.get('code_challenge') || '';
    const codeChallengeMethod = (params.get('code_challenge_method') || '').trim();
    if (codeChallengeMethod && codeChallengeMethod !== 'S256') {
      throw new OAuthHttpError(400, 'invalid_request', 'code_challenge_method must be S256');
    }
    const resource = params.get('resource') || this.mcpUrl;
    if (!this.allowedResources.has(resource)) throw new OAuthHttpError(400, 'invalid_target', 'Unknown resource');
    const scopeText = (params.get('scope') || '').trim();
    const scopes = scopeText ? [...new Set(scopeText.split(/\s+/).filter(Boolean))].slice(0, 16) : [SCOPE];
    const state = params.get('state') || '';
    if (state.length > 4096) throw new OAuthHttpError(400, 'invalid_request', 'state is too long');
    return { client, clientId, redirectUri, codeChallenge, resource, scopes, state };
  }

  createPending(auth) {
    this.prune();
    if (this.pending.size >= MAX_PENDING) {
      throw new OAuthHttpError(429, 'temporarily_unavailable', 'Too many pending authorization requests; try again shortly');
    }
    const txn = crypto.randomBytes(24).toString('base64url');
    this.pending.set(txn, {
      clientId: auth.clientId,
      clientName: auth.client.clientName,
      redirectUri: auth.redirectUri,
      codeChallenge: auth.codeChallenge,
      resource: auth.resource,
      scopes: auth.scopes,
      state: auth.state,
      expiresAt: Date.now() + PENDING_TTL_MS,
      attempts: 0,
    });
    return txn;
  }

  getPending(txn) {
    this.prune();
    return this.pending.get(txn) || null;
  }

  approvalPage(txn, pending, message = '') {
    const scopes = pending.scopes.join(' ');
    return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>允许本机 Shell 连接</title>
<style>
:root { color-scheme: light dark; }
body { font-family: system-ui, "Segoe UI", sans-serif; max-width: 42rem; margin: 4rem auto; padding: 0 1rem; line-height: 1.55; }
main { border: 1px solid color-mix(in srgb, CanvasText 20%, transparent); border-radius: 14px; padding: 1.5rem; }
h1 { font-size: 1.35rem; margin-top: 0; }
dl { display: grid; grid-template-columns: max-content 1fr; gap: 0.35rem 0.85rem; }
dt { opacity: 0.72; }
dd { margin: 0; overflow-wrap: anywhere; }
form { margin-top: 1.25rem; display: grid; gap: 0.75rem; }
label { display: grid; gap: 0.35rem; }
input { font: inherit; padding: 0.55rem 0.65rem; border-radius: 8px; border: 1px solid color-mix(in srgb, CanvasText 30%, transparent); background: Canvas; color: CanvasText; }
button { font: inherit; font-weight: 600; padding: 0.65rem 0.9rem; border: 0; border-radius: 8px; background: #2f6feb; color: white; cursor: pointer; width: fit-content; }
.error { color: #c62828; }
.note { opacity: 0.75; font-size: 0.92rem; }
</style>
</head>
<body>
<main>
<h1>允许 Gemini 控制本机 Shell？</h1>
<p>应用 <strong>${htmlEscape(pending.clientName)}</strong> 请求连接 <code>${htmlEscape(this.mcpUrl)}</code>。</p>
${this.fileAccess ? '<p>此入口还可以读写本机文件。</p>' : ''}
<dl>
<dt>客户端</dt><dd><code>${htmlEscape(pending.clientId)}</code></dd>
<dt>回调地址</dt><dd><code>${htmlEscape(pending.redirectUri)}</code></dd>
<dt>权限</dt><dd><code>${htmlEscape(scopes)}</code></dd>
</dl>
${message ? `<p class="error">${htmlEscape(message)}</p>` : ''}
<form method="post" action="${htmlEscape(this.approvePath)}">
<input type="hidden" name="txn" value="${htmlEscape(txn)}">
<label>本机批准码
<input name="owner_code" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" autofocus required>
</label>
<button type="submit">允许连接</button>
</form>
<p class="note">批准码保存在运行 local-shell-mcp 的电脑上（%LOCALAPPDATA%\\local-shell-mcp\\owner.txt）。只在确认是你本人刚发起的连接时输入。</p>
</main>
</body>
</html>`;
  }

  approve(txn, providedOwnerCode) {
    this.prune();
    const pending = this.pending.get(txn);
    if (!pending) {
      const replay = this.approvalRedirects.get(txn);
      if (replay && replay.expiresAt > Date.now()) {
        if (!safeEqualStrings(String(providedOwnerCode || '').trim(), this.ownerCode)) {
          throw new OAuthHttpError(401, 'access_denied', '本机批准码不正确。');
        }
        this.logger.debug?.(`[oauth] replayed approval client=${replay.clientId}`);
        return replay.redirect;
      }
      throw new OAuthHttpError(404, 'invalid_request', '这个授权请求已过期或不存在，请回到 Gemini 重新发起连接。');
    }
    if (!safeEqualStrings(String(providedOwnerCode || '').trim(), this.ownerCode)) {
      pending.attempts += 1;
      if (pending.attempts >= MAX_PENDING_ATTEMPTS) {
        this.pending.delete(txn);
        throw new OAuthHttpError(403, 'access_denied', '批准码错误次数过多，请回到 Gemini 重新发起连接。');
      }
      throw new OAuthHttpError(401, 'access_denied', '本机批准码不正确。');
    }
    this.pending.delete(txn);
    if (this.codes.size >= MAX_CODES) {
      this.prune();
      if (this.codes.size >= MAX_CODES) {
        const oldest = [...this.codes.entries()].sort((a, b) => a[1].expiresAt - b[1].expiresAt)[0];
        if (oldest) this.codes.delete(oldest[0]);
      }
    }
    const code = crypto.randomBytes(32).toString('base64url');
    this.codes.set(code, {
      clientId: pending.clientId,
      redirectUri: pending.redirectUri,
      codeChallenge: pending.codeChallenge,
      resource: pending.resource,
      scopes: pending.scopes,
      state: pending.state,
      expiresAt: Date.now() + CODE_TTL_MS,
    });
    const target = new URL(pending.redirectUri);
    target.searchParams.set('code', code);
    if (pending.state) target.searchParams.set('state', pending.state);
    this.approvalRedirects.set(txn, {
      redirect: target.href,
      clientId: pending.clientId,
      expiresAt: Date.now() + CODE_TTL_MS,
    });
    this.logger.debug?.(`[oauth] approved client=${pending.clientId}`);
    return target.href;
  }

  issueTokens(clientId, scopes, resource) {
    const accessToken = crypto.randomBytes(32).toString('base64url');
    const refreshToken = crypto.randomBytes(48).toString('base64url');
    const now = Date.now();
    this.access.set(sha256Hex(accessToken), {
      hash: sha256Hex(accessToken),
      clientId,
      scopes,
      resource,
      expiresAt: now + ACCESS_TTL_MS,
    });
    this.refresh.set(sha256Hex(refreshToken), {
      hash: sha256Hex(refreshToken),
      clientId,
      scopes,
      resource,
      expiresAt: now + REFRESH_TTL_MS,
    });
    this.saveState();
    return {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: Math.floor(ACCESS_TTL_MS / 1000),
      refresh_token: refreshToken,
      scope: scopes.join(' '),
    };
  }

  verifyAccessToken(token) {
    if (!token) return null;
    const hash = sha256Hex(token);
    const item = this.access.get(hash);
    if (!item) return null;
    if (item.expiresAt <= Date.now()) {
      this.access.delete(hash);
      this.saveState();
      return null;
    }
    return {
      token,
      clientId: item.clientId,
      scopes: item.scopes || [],
      expiresAt: Math.floor(item.expiresAt / 1000),
      resource: item.resource ? new URL(item.resource) : undefined,
    };
  }

  extractTokenRequestClient(req, form) {
    let basic = null;
    try {
      basic = parseBasicAuthorization(req.headers.authorization);
    } catch (error) {
      throw error;
    }
    const formId = form.get('client_id') || '';
    const formSecret = form.get('client_secret') || '';
    if (basic) {
      if (formId && formId !== basic.clientId) throw new OAuthHttpError(400, 'invalid_request', 'client_id does not match HTTP Basic');
      if (formSecret && !safeEqualStrings(formSecret, basic.clientSecret)) throw new OAuthHttpError(400, 'invalid_request', 'client_secret does not match HTTP Basic');
      return { clientId: formId || basic.clientId, clientSecret: formSecret || basic.clientSecret };
    }
    if (!formId) throw new OAuthHttpError(400, 'invalid_request', 'client_id is required');
    return { clientId: formId, clientSecret: formSecret };
  }

  async handleToken(req, res) {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST, OPTIONS');
      sendTextError(res, 405, 'Method Not Allowed');
      return;
    }
    const text = await readBody(req);
    const form = parseFormOrJson(text, req.headers['content-type']);
    const creds = this.extractTokenRequestClient(req, form);
    const client = this.clients.get(creds.clientId);
    if (!client || !this.verifyClientCredential(client, creds.clientSecret)) {
      const err = new OAuthHttpError(401, 'invalid_client', 'Client authentication failed');
      this.logger.warn?.(`[oauth] token client authentication failed client=${creds.clientId || '-'}`);
      const headers = { 'WWW-Authenticate': 'Basic realm="local-shell-mcp"' };
      sendJson(res, 401, { error: err.code, error_description: err.description }, headers);
      return;
    }
    const grantType = form.get('grant_type') || '';
    if (grantType === 'authorization_code') {
      const code = form.get('code') || '';
      const codeRecord = code ? this.codes.get(code) : null;
      if (codeRecord) this.codes.delete(code);
      if (!codeRecord || codeRecord.expiresAt <= Date.now() || codeRecord.clientId !== client.clientId) {
        throw new OAuthHttpError(400, 'invalid_grant', 'Invalid or expired authorization code');
      }
      if (codeRecord.codeChallenge) {
        const verifier = form.get('code_verifier') || '';
        const challenge = crypto.createHash('sha256').update(verifier, 'utf8').digest('base64url');
        if (!verifier || !safeEqualStrings(challenge, codeRecord.codeChallenge)) {
          throw new OAuthHttpError(400, 'invalid_grant', 'PKCE verification failed');
        }
      }
      const redirectUri = form.get('redirect_uri');
      if (redirectUri && !redirectMatches(redirectUri, codeRecord.redirectUri)) {
        throw new OAuthHttpError(400, 'invalid_grant', 'redirect_uri does not match the authorization request');
      }
      const tokens = this.issueTokens(client.clientId, codeRecord.scopes, codeRecord.resource);
      this.logger.debug?.(`[oauth] issued tokens for client=${client.clientId}`);
      sendJson(res, 200, tokens);
      return;
    }
    if (grantType === 'refresh_token') {
      const refreshToken = form.get('refresh_token') || '';
      const hash = sha256Hex(refreshToken);
      const record = this.refresh.get(hash);
      if (!record || record.expiresAt <= Date.now() || record.clientId !== client.clientId) {
        throw new OAuthHttpError(400, 'invalid_grant', 'Invalid or expired refresh token');
      }
      const requestedScopes = form.get('scope');
      const scopes = requestedScopes
        ? [...new Set(requestedScopes.split(/\s+/).filter(Boolean))]
        : record.scopes;
      const accessToken = crypto.randomBytes(32).toString('base64url');
      this.access.set(sha256Hex(accessToken), {
        hash: sha256Hex(accessToken),
        clientId: client.clientId,
        scopes,
        resource: record.resource,
        expiresAt: Date.now() + ACCESS_TTL_MS,
      });
      this.saveState();
      this.logger.debug?.(`[oauth] refreshed access token for client=${client.clientId}`);
      sendJson(res, 200, {
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: Math.floor(ACCESS_TTL_MS / 1000),
        refresh_token: refreshToken,
        scope: scopes.join(' '),
      });
      return;
    }
    throw new OAuthHttpError(400, 'unsupported_grant_type', 'Unsupported grant_type');
  }

  metadata() {
    return {
      issuer: this.issuer,
      authorization_endpoint: `${this.publicBase}${this.authorizePath}`,
      token_endpoint: `${this.publicBase}${this.tokenPath}`,
      registration_endpoint: `${this.publicBase}${this.registerPath}`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post', 'none'],
      scopes_supported: [SCOPE],
    };
  }

  protectedResourceMetadata() {
    return {
      resource: this.mcpUrl,
      authorization_servers: [this.issuer],
      scopes_supported: [SCOPE],
      bearer_methods_supported: ['header'],
      resource_name: 'local-shell-mcp',
    };
  }

  async handle(req, res, url) {
    const pathname = url.pathname;
    const isPrm = this.protectedResourcePaths.includes(pathname);
    const isAsMetadata = this.authorizationServerMetadataPaths.includes(pathname);
    const isOAuthRoute = isPrm || isAsMetadata || pathname === this.registerPath
      || pathname === this.authorizePath || pathname === this.tokenPath || pathname === this.approvePath;
    if (!isOAuthRoute) return false;

    if (req.method === 'OPTIONS') {
      addCorsHeaders(res, 'GET, POST, OPTIONS');
      res.writeHead(204, { 'Cache-Control': 'no-store' });
      res.end();
      return true;
    }

    try {
      if (isPrm) {
        if (req.method !== 'GET') {
          res.setHeader('Allow', 'GET, OPTIONS');
          sendTextError(res, 405, 'Method Not Allowed');
          return true;
        }
        addCorsHeaders(res, 'GET, OPTIONS');
        sendJson(res, 200, this.protectedResourceMetadata());
        return true;
      }
      if (isAsMetadata) {
        if (req.method !== 'GET') {
          res.setHeader('Allow', 'GET, OPTIONS');
          sendTextError(res, 405, 'Method Not Allowed');
          return true;
        }
        addCorsHeaders(res, 'GET, OPTIONS');
        sendJson(res, 200, this.metadata());
        return true;
      }
      if (pathname === this.registerPath) {
        addCorsHeaders(res, 'POST, OPTIONS');
        if (req.method !== 'POST') {
          res.setHeader('Allow', 'POST, OPTIONS');
          sendTextError(res, 405, 'Method Not Allowed');
          return true;
        }
        const text = await readBody(req);
        let body;
        try {
          body = JSON.parse(text || '{}');
        } catch {
          throw new OAuthHttpError(400, 'invalid_client_metadata', 'Registration body must be JSON');
        }
        const result = this.registerClient(body);
        sendJson(res, 201, result);
        return true;
      }
      if (pathname === this.authorizePath) {
        if (!['GET', 'POST'].includes(req.method)) {
          res.setHeader('Allow', 'GET, POST, OPTIONS');
          sendTextError(res, 405, 'Method Not Allowed');
          return true;
        }
        const params = new URLSearchParams(url.searchParams);
        if (req.method === 'POST') {
          const bodyParams = parseFormOrJson(await readBody(req), req.headers['content-type']);
          for (const [key, value] of bodyParams) params.set(key, value);
        }
        const auth = this.validateAuthorizeParams(params);
        const txn = this.createPending(auth);
        this.logger.debug?.(`[oauth] authorize client=${auth.clientId}`);
        const target = `${this.publicBase}${this.approvePath}?txn=${encodeURIComponent(txn)}`;
        res.writeHead(302, { Location: target, 'Cache-Control': 'no-store' });
        res.end();
        return true;
      }
      if (pathname === this.approvePath) {
        if (!['GET', 'POST'].includes(req.method)) {
          res.setHeader('Allow', 'GET, POST, OPTIONS');
          sendTextError(res, 405, 'Method Not Allowed');
          return true;
        }
        if (req.method === 'GET') {
          const txn = url.searchParams.get('txn') || '';
          const pending = this.getPending(txn);
          if (!pending) {
            sendHtmlError(res, 404, '授权请求不存在', '这个授权请求已过期或不存在，请回到 Gemini 重新发起连接。');
            return true;
          }
          const html = this.approvalPage(txn, pending);
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Length': Buffer.byteLength(html),
            'Cache-Control': 'no-store',
            'X-Frame-Options': 'DENY',
            'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
            'Referrer-Policy': 'no-referrer',
          });
          res.end(html);
          return true;
        }
        const form = parseFormOrJson(await readBody(req), req.headers['content-type']);
        const txn = form.get('txn') || '';
        const ownerCode = form.get('owner_code') || '';
        try {
          const redirectUrl = this.approve(txn, ownerCode);
          res.writeHead(302, { Location: redirectUrl, 'Cache-Control': 'no-store' });
          res.end();
        } catch (error) {
          if (error instanceof OAuthHttpError && error.code === 'access_denied') {
            const pending = this.getPending(txn);
            if (pending) {
              const html = this.approvalPage(txn, pending, error.description);
              res.writeHead(401, {
                'Content-Type': 'text/html; charset=utf-8',
                'Content-Length': Buffer.byteLength(html),
                'Cache-Control': 'no-store',
                'X-Frame-Options': 'DENY',
                'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
                'Referrer-Policy': 'no-referrer',
              });
              res.end(html);
              return true;
            }
            sendHtmlError(res, 403, '授权失败', error.description);
            return true;
          }
          if (error instanceof OAuthHttpError) {
            sendHtmlError(res, error.status, '授权失败', error.description);
            return true;
          }
          throw error;
        }
        return true;
      }
      if (pathname === this.tokenPath) {
        addCorsHeaders(res, 'POST, OPTIONS');
        await this.handleToken(req, res);
        return true;
      }
    } catch (error) {
      if (res.headersSent) {
        res.end();
        return true;
      }
      if (error instanceof OAuthHttpError) {
        this.logger.warn?.(`[oauth] ${req.method} ${pathname} -> ${error.status} ${error.code}: ${error.description}`);
        if (pathname === this.authorizePath || pathname === this.approvePath) {
          sendHtmlError(res, error.status, '授权失败', error.description);
        } else {
          sendJson(res, error.status, { error: error.code, error_description: error.description });
        }
        return true;
      }
      this.logger.error?.(`[local-shell-mcp] OAuth request failed: ${error?.stack || error}`);
      sendTextError(res, 500, 'Internal Server Error');
      return true;
    }
    return false;
  }
}

export const oauthInternal = {
  allowedRedirect,
  redirectMatches,
  isLoopbackHost,
};
