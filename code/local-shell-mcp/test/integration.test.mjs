import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import sharp from 'sharp';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BUNDLE = path.resolve(__dirname, '..', 'local-shell-mcp.mjs');
const PUBLIC_PATH = '/local-shell-mcp';
const FOR_WEB_PATH = '/local-shell-mcp-for-web';

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(check, { timeoutMs = 10000, intervalMs = 100 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = check();
    if (value) return value;
    await delay(intervalMs);
  }
  return check();
}

function sha256Base64Url(value) {
  return crypto.createHash('sha256').update(value, 'utf8').digest('base64url');
}

function randomVerifier() {
  return crypto.randomBytes(32).toString('base64url');
}

async function freePort() {
  const listener = net.createServer();
  await new Promise((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', resolve);
  });
  const port = listener.address().port;
  await new Promise((resolve) => listener.close(resolve));
  return port;
}

function startServer({ port, stateDir, publicBase, forWebPath, env, extraArgs = [], debug = true }) {
  const args = [
    BUNDLE,
    '--public-base-url', publicBase,
    '--public-path', PUBLIC_PATH,
    '--port', String(port),
    '--state-dir', stateDir,
    '--sync-wait-ms', '2000',
  ];
  if (forWebPath) args.push('--for-web-path', forWebPath);
  if (debug) args.push('--debug');
  args.push(...extraArgs);
  const child = spawn(
    process.execPath,
    args,
    {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env: {
        ...process.env,
        LOCAL_SHELL_MCP_FOR_WEB_PATH: '',
        LOCAL_SHELL_MCP_CWD: '',
        ...(env || {}),
      },
    },
  );
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
  child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
  child.on('error', (error) => { stderr += `\nchild spawn error: ${error.stack || error}\n`; });

  const ready = new Promise((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error(`Server did not become ready.\nstdout:\n${stdout}\nstderr:\n${stderr}`)), 15000);
    const check = () => {
      for (const line of stdout.split(/\r?\n/)) {
        if (!line.startsWith('{')) continue;
        try {
          const value = JSON.parse(line);
          if (value.ready === true) {
            clearTimeout(deadline);
            resolve(value);
            return true;
          }
        } catch {
          // not the ready line
        }
      }
      return false;
    };
    child.stdout.on('data', () => { if (check()) return; });
    child.once('exit', (code) => {
      if (code !== 0) {
        clearTimeout(deadline);
        reject(new Error(`Server exited early with code ${code}.\nstdout:\n${stdout}\nstderr:\n${stderr}`));
      }
    });
    if (check()) return;
  });

  return { child, ready, logs: () => ({ stdout, stderr }) };
}

async function stopServer(child) {
  if (!child || child.exitCode !== null) return;
  try { child.kill(); } catch { /* ignore */ }
  await delay(400);
  if (child.exitCode === null) {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    await delay(300);
  }
}

async function registerClient(base, { method = 'client_secret_basic', redirectUri, name = 'local-shell-mcp integration', oauthBase = base } = {}) {
  const res = await fetch(`${oauthBase}/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client_name: name,
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: method,
    }),
  });
  const body = await res.json();
  return { res, body };
}

async function authorize(base, { clientId, redirectUri, verifier, scope = 'local-shell', resource, pkce = true, oauthBase = base }) {
  const url = new URL(`${oauthBase}/authorize`);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  if (pkce) {
    url.searchParams.set('code_challenge', sha256Base64Url(verifier));
    url.searchParams.set('code_challenge_method', 'S256');
  }
  url.searchParams.set('state', 'test-state');
  url.searchParams.set('scope', scope);
  if (resource) url.searchParams.set('resource', resource);
  const res = await fetch(url, { redirect: 'manual' });
  const location = res.headers.get('location') || '';
  const txn = new URL(location).searchParams.get('txn');
  return { res, location, txn };
}

async function approve(base, txn, ownerCode, { oauthBase = base } = {}) {
  return fetch(`${oauthBase}/oauth/approve`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ txn, owner_code: ownerCode }).toString(),
    redirect: 'manual',
  });
}

async function exchangeCode(base, { clientId, clientSecret, method, code, redirectUri, verifier, oauthBase = base }) {
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
  });
  if (verifier) form.set('code_verifier', verifier);
  const headers = { 'content-type': 'application/x-www-form-urlencoded' };
  if (method === 'client_secret_basic') {
    const credentials = Buffer.from(`${clientId}:${clientSecret}`, 'utf8').toString('base64');
    headers.authorization = `Basic ${credentials}`;
  } else if (method === 'client_secret_post') {
    form.set('client_id', clientId);
    form.set('client_secret', clientSecret);
  } else {
    form.set('client_id', clientId);
  }
  const res = await fetch(`${oauthBase}/token`, { method: 'POST', headers, body: form.toString() });
  return { res, body: await res.json() };
}

async function refreshToken(base, { clientId, clientSecret, refreshToken, oauthBase = base }) {
  const credentials = Buffer.from(`${clientId}:${clientSecret}`, 'utf8').toString('base64');
  const res = await fetch(`${oauthBase}/token`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      authorization: `Basic ${credentials}`,
    },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken }).toString(),
  });
  return { res, body: await res.json() };
}

async function rpc(base, token, method, params, { id, isNotification = false, endpointPath = PUBLIC_PATH } = {}) {
  const payload = { jsonrpc: '2.0', method };
  if (!isNotification) payload.id = id ?? 1;
  if (params !== undefined) payload.params = params;
  const headers = {
    authorization: `Bearer ${token}`,
    accept: 'application/json, text/event-stream',
    'content-type': 'application/json',
  };
  if (method !== 'initialize') headers['mcp-protocol-version'] = '2025-11-25';
  const res = await fetch(`${base}${endpointPath}`, { method: 'POST', headers, body: JSON.stringify(payload) });
  const text = await res.text();
  let body = null;
  if (text) {
    try { body = JSON.parse(text); } catch { body = text; }
  }
  return { res, body, text };
}

async function toolCall(base, token, name, args, id, options = {}) {
  const result = await rpc(base, token, 'tools/call', { name, arguments: args }, { id, ...options });
  assert.equal(result.res.status, 200, `tools/call ${name} HTTP status; body=${result.text}`);
  const data = result.body;
  assert.ok(data && data.result, `tools/call ${name} returned no result: ${result.text}`);
  const text = data.result.content?.[0]?.text;
  let payload;
  try { payload = JSON.parse(text); } catch { payload = null; }
  return { result: data.result, payload, text, raw: data };
}

async function waitForJobDone(base, token, id, attempts = 12) {
  let last;
  for (let i = 0; i < attempts; i += 1) {
    const called = await toolCall(base, token, 'wjob', { id, wait: true }, 100 + i);
    last = called;
    if (called.payload && called.payload.status !== 'running') return called;
  }
  return last;
}

async function obtainToken(base, {
  oauthBase = base,
  ownerCode,
  redirectUri,
  method = 'client_secret_basic',
  name = 'integration client',
  resource,
} = {}) {
  const registered = await registerClient(base, { oauthBase, method, redirectUri, name });
  assert.equal(registered.res.status, 201, JSON.stringify(registered.body));
  const client = registered.body;
  const verifier = randomVerifier();
  const auth = await authorize(base, {
    oauthBase,
    clientId: client.client_id,
    redirectUri,
    verifier,
    resource,
  });
  assert.equal(auth.res.status, 302, await auth.res.clone().text());
  const approvalPage = await fetch(auth.location);
  assert.equal(approvalPage.status, 200);
  const approvalHtml = await approvalPage.text();
  const approved = await approve(base, auth.txn, ownerCode, { oauthBase });
  assert.equal(approved.status, 302);
  const code = new URL(approved.headers.get('location')).searchParams.get('code');
  assert.ok(code);
  const exchanged = await exchangeCode(base, {
    oauthBase,
    clientId: client.client_id,
    clientSecret: client.client_secret,
    method,
    code,
    redirectUri,
    verifier,
  });
  assert.equal(exchanged.res.status, 200, JSON.stringify(exchanged.body));
  return {
    client,
    clientSecret: client.client_secret,
    tokens: exchanged.body,
    approvalHtml,
  };
}

function parseImageResult(result) {
  const image = result.content.find((item) => item.type === 'image');
  const text = result.content.find((item) => item.type === 'text');
  assert.ok(image, 'read_image returned no image content');
  assert.ok(text, 'read_image returned no metadata text');
  return { image, metadata: JSON.parse(text.text) };
}

test('local-shell-mcp public OAuth and MCP integration', async () => {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const mcpUrl = `${base}${PUBLIC_PATH}`;
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-shell-mcp-test-'));
  const { child, ready, logs } = startServer({ port, stateDir, publicBase: base });
  let running = true;
  try {
    const info = await ready;
    assert.equal(info.ready, true);
    assert.equal(info.public_url, mcpUrl);
    assert.deepEqual(info.tools, ['wsh', 'wjob', 'wstop']);

    const ownerCode = fs.readFileSync(path.join(stateDir, 'owner.txt'), 'utf8').trim();
    assert.ok(ownerCode.length >= 8);

    // Metadata and unauthenticated challenge.
    const prmRootRes = await fetch(`${base}/.well-known/oauth-protected-resource`);
    assert.equal(prmRootRes.status, 200);
    const prmRoot = await prmRootRes.json();
    assert.equal(prmRoot.resource, mcpUrl);
    assert.deepEqual(prmRoot.authorization_servers, [base]);
    assert.deepEqual(prmRoot.bearer_methods_supported, ['header']);
    const prmPathRes = await fetch(`${base}/.well-known/oauth-protected-resource${PUBLIC_PATH}`);
    assert.equal(prmPathRes.status, 200);
    assert.equal((await prmPathRes.json()).resource, mcpUrl);
    const asRes = await fetch(`${base}/.well-known/oauth-authorization-server`);
    assert.equal(asRes.status, 200);
    const asMeta = await asRes.json();
    assert.equal(asMeta.issuer, base);
    assert.equal(asMeta.authorization_endpoint, `${base}/authorize`);
    assert.equal(asMeta.token_endpoint, `${base}/token`);
    assert.equal(asMeta.registration_endpoint, `${base}/register`);
    assert.ok(asMeta.token_endpoint_auth_methods_supported.includes('client_secret_basic'));
    assert.ok(asMeta.token_endpoint_auth_methods_supported.includes('client_secret_post'));
    assert.ok(asMeta.token_endpoint_auth_methods_supported.includes('none'));

    const unauth = await fetch(mcpUrl, { method: 'HEAD' });
    assert.equal(unauth.status, 401);
    assert.match(unauth.headers.get('www-authenticate') || '', /resource_metadata="[^"]*oauth-protected-resource\/local-shell-mcp"/);

    // Host allowlist rejects a foreign Host header.
    const badHostStatus = await new Promise((resolve, reject) => {
      const req = http.request({
        hostname: '127.0.0.1',
        port,
        path: `/healthz`,
        method: 'GET',
        headers: { Host: 'evil.example' },
      }, (res) => { res.resume(); resolve(res.statusCode); });
      req.on('error', reject);
      req.end();
    });
    assert.equal(badHostStatus, 403);

    const redirectUri = `${base}/callback`;
    const badRedirect = await registerClient(base, { redirectUri: 'https://evil.example/callback' });
    assert.equal(badRedirect.res.status, 400);
    assert.equal(badRedirect.body.error, 'invalid_redirect_uri');

    // Confidential client with Basic auth, wrong password then correct password.
    const registered = await registerClient(base, { method: 'client_secret_basic', redirectUri });
    assert.equal(registered.res.status, 201, JSON.stringify(registered.body));
    const client = registered.body;
    assert.ok(client.client_id);
    assert.ok(client.client_secret);
    const verifier = randomVerifier();
    const auth = await authorize(base, { clientId: client.client_id, redirectUri, verifier, resource: mcpUrl });
    assert.equal(auth.res.status, 302);
    assert.ok(auth.txn);
    assert.equal((await fetch(auth.location)).status, 200);

    const wrong = await approve(base, auth.txn, 'wrong-owner-code');
    assert.equal(wrong.status, 401);
    assert.match(await wrong.text(), /批准码不正确/);
    const approved = await approve(base, auth.txn, ownerCode);
    assert.equal(approved.status, 302);
    const approvedLocation = new URL(approved.headers.get('location'));
    const code = approvedLocation.searchParams.get('code');
    assert.ok(code);
    assert.equal(approvedLocation.searchParams.get('state'), 'test-state');
    assert.equal(approvedLocation.pathname, '/callback');

    const exchanged = await exchangeCode(base, {
      clientId: client.client_id,
      clientSecret: client.client_secret,
      method: 'client_secret_basic',
      code,
      redirectUri,
      verifier,
    });
    assert.equal(exchanged.res.status, 200, JSON.stringify(exchanged.body));
    const tokens = exchanged.body;
    assert.ok(tokens.access_token);
    assert.ok(tokens.refresh_token);
    assert.equal(tokens.token_type, 'Bearer');
    assert.equal(tokens.expires_in, 3600);

    const reuse = await exchangeCode(base, {
      clientId: client.client_id,
      clientSecret: client.client_secret,
      method: 'client_secret_basic',
      code,
      redirectUri,
      verifier,
    });
    assert.equal(reuse.res.status, 400);
    assert.equal(reuse.body.error, 'invalid_grant');

    // Refresh token.
    const refreshed = await refreshToken(base, {
      clientId: client.client_id,
      clientSecret: client.client_secret,
      refreshToken: tokens.refresh_token,
    });
    assert.equal(refreshed.res.status, 200, JSON.stringify(refreshed.body));
    assert.ok(refreshed.body.access_token);
    assert.equal(refreshed.body.refresh_token, tokens.refresh_token);

    // Public client: no secret, client_id in form body.
    const publicRegistered = await registerClient(base, { method: 'none', redirectUri, name: 'public test' });
    assert.equal(publicRegistered.res.status, 201, JSON.stringify(publicRegistered.body));
    assert.equal(publicRegistered.body.token_endpoint_auth_method, 'none');
    assert.equal(publicRegistered.body.client_secret, undefined);
    const publicVerifier = randomVerifier();
    const publicAuth = await authorize(base, {
      clientId: publicRegistered.body.client_id,
      redirectUri,
      verifier: publicVerifier,
    });
    assert.equal(publicAuth.res.status, 302);
    const publicApproved = await approve(base, publicAuth.txn, ownerCode);
    assert.equal(publicApproved.status, 302);
    const publicCode = new URL(publicApproved.headers.get('location')).searchParams.get('code');
    const publicExchanged = await exchangeCode(base, {
      clientId: publicRegistered.body.client_id,
      method: 'none',
      code: publicCode,
      redirectUri,
      verifier: publicVerifier,
    });
    assert.equal(publicExchanged.res.status, 200, JSON.stringify(publicExchanged.body));
    const publicAccessToken = publicExchanged.body.access_token;

    // Gemini desktop DCR: client_secret_post with six Google callbacks.
    // The registration response must issue a secret and honor the method.
    const googleId = 'user_bound_custom-mcp-integration';
    const googleRedirects = [
      `https://oauth-redirect-sandbox.googleusercontent.com/r/${googleId}`,
      `https://oauth-redirect-test.googleusercontent.com/r/${googleId}`,
      `https://oauth-redirect.googleusercontent.com/r/${googleId}`,
      `https://oauth-redirect-sandbox.googleusercontent.com/a/${googleId}`,
      `https://oauth-redirect-test.googleusercontent.com/a/${googleId}`,
      `https://oauth-redirect.googleusercontent.com/a/${googleId}`,
    ];
    const geminiRegRes = await fetch(`${base}/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Google',
        redirect_uris: googleRedirects,
        token_endpoint_auth_method: 'client_secret_post',
        grant_types: ['authorization_code', 'refresh_token'],
        scope: 'local-shell',
      }),
    });
    assert.equal(geminiRegRes.status, 201, await geminiRegRes.clone().text());
    const geminiClient = await geminiRegRes.json();
    assert.equal(geminiClient.token_endpoint_auth_method, 'client_secret_post');
    assert.ok(geminiClient.client_secret);
    assert.equal(geminiClient.client_secret_expires_at, 0);
    assert.deepEqual(geminiClient.redirect_uris, googleRedirects);
    assert.equal(geminiClient.scope, 'local-shell');
    assert.equal(geminiClient.client_name, 'Google');
    assert.deepEqual(geminiClient.grant_types, ['authorization_code', 'refresh_token']);
    assert.deepEqual(geminiClient.response_types, ['code']);
    const geminiVerifier = randomVerifier();
    const geminiAuth = await authorize(base, {
      clientId: geminiClient.client_id,
      redirectUri: googleRedirects[2],
      verifier: geminiVerifier,
    });
    assert.equal(geminiAuth.res.status, 302);
    const geminiApprovalPage = await fetch(geminiAuth.location);
    assert.equal(geminiApprovalPage.status, 200);
    const geminiPageCsp = geminiApprovalPage.headers.get('content-security-policy') || '';
    assert.match(geminiPageCsp, /default-src 'none'/);
    assert.doesNotMatch(geminiPageCsp, /form-action/);
    await geminiApprovalPage.text();
    const geminiApproved = await approve(base, geminiAuth.txn, ownerCode);
    assert.equal(geminiApproved.status, 302);
    const geminiApprovedAgain = await approve(base, geminiAuth.txn, ownerCode);
    assert.equal(geminiApprovedAgain.status, 302);
    assert.equal(geminiApprovedAgain.headers.get('location'), geminiApproved.headers.get('location'));
    const geminiApprovedWrong = await approve(base, geminiAuth.txn, 'wrong-owner-code');
    assert.equal(geminiApprovedWrong.status, 403);
    const geminiCode = new URL(geminiApproved.headers.get('location')).searchParams.get('code');
    const geminiExchanged = await exchangeCode(base, {
      clientId: geminiClient.client_id,
      clientSecret: geminiClient.client_secret,
      method: 'client_secret_post',
      code: geminiCode,
      redirectUri: googleRedirects[2],
      verifier: geminiVerifier,
    });
    assert.equal(geminiExchanged.res.status, 200, JSON.stringify(geminiExchanged.body));
    const geminiAccessToken = geminiExchanged.body.access_token;

    // Manual OAuth-shaped flow: a confidential client can authorize without
    // PKCE parameters, matching the reference's permissive authorize/token
    // handling (PKCE is still verified whenever a challenge was stored).
    const noPkceAuth = await authorize(base, {
      clientId: geminiClient.client_id,
      redirectUri: googleRedirects[2],
      pkce: false,
    });
    assert.equal(noPkceAuth.res.status, 302);
    const noPkceApproved = await approve(base, noPkceAuth.txn, ownerCode);
    assert.equal(noPkceApproved.status, 302);
    const noPkceCode = new URL(noPkceApproved.headers.get('location')).searchParams.get('code');
    const noPkceExchanged = await exchangeCode(base, {
      clientId: geminiClient.client_id,
      clientSecret: geminiClient.client_secret,
      method: 'client_secret_post',
      code: noPkceCode,
      redirectUri: googleRedirects[2],
    });
    assert.equal(noPkceExchanged.res.status, 200, JSON.stringify(noPkceExchanged.body));

    // Authenticated HEAD/GET behavior.
    const authedHead = await fetch(mcpUrl, { method: 'HEAD', headers: { authorization: `Bearer ${tokens.access_token}` } });
    assert.equal(authedHead.status, 200);
    const authedGet = await fetch(mcpUrl, { method: 'GET', headers: { authorization: `Bearer ${tokens.access_token}` } });
    assert.equal(authedGet.status, 405);

    // MCP handshake and tool list.
    const initialize = await rpc(base, tokens.access_token, 'initialize', {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'local-shell-mcp-test', version: '1.0.0' },
    }, { id: 1 });
    assert.equal(initialize.res.status, 200, initialize.text);
    assert.equal(initialize.body.result.protocolVersion, '2025-11-25');
    assert.equal(initialize.body.result.serverInfo.name, 'local-shell-mcp');
    assert.match(initialize.body.result.instructions, /wsh/);

    const initialized = await rpc(base, tokens.access_token, 'notifications/initialized', undefined, { isNotification: true });
    assert.equal(initialized.res.status, 202, initialized.text);

    const listed = await rpc(base, tokens.access_token, 'tools/list', {}, { id: 2 });
    assert.equal(listed.res.status, 200, listed.text);
    const tools = listed.body.result.tools;
    assert.deepEqual(tools.map((tool) => tool.name).sort(), ['wjob', 'wsh', 'wstop']);
    assert.ok(tools.length === 3);
    const normalizedTools = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
    assert.equal(normalizedTools.wsh.annotations.destructiveHint, true);
    assert.equal(normalizedTools.wsh.annotations.openWorldHint, true);
    assert.equal(normalizedTools.wjob.annotations.readOnlyHint, true);
    assert.equal(normalizedTools.wstop.annotations.destructiveHint, true);
    assert.equal(normalizedTools.wjob.name.length, 4);

    // Simple command, non-zero exit, and working directory.
    const simple = await toolCall(base, tokens.access_token, 'wsh', { cmd: "Write-Output 'hello-local-shell'" }, 10);
    assert.equal(simple.result.isError, undefined);
    assert.equal(simple.payload.status, 'done');
    assert.equal(simple.payload.exit_code, 0);
    assert.match(simple.payload.stdout, /hello-local-shell/);
    assert.match(simple.payload.id, /^j[0-9a-f]{8}$/);

    const failed = await toolCall(base, tokens.access_token, 'wsh', { cmd: "Write-Output 'will-fail'; exit 7" }, 11);
    assert.equal(failed.payload.status, 'failed');
    assert.equal(failed.payload.exit_code, 7);
    assert.match(failed.payload.stdout, /will-fail/);

    const cwdDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-shell-mcp-cwd-'));
    try {
      const cwd = await toolCall(base, tokens.access_token, 'wsh', {
        cmd: '(Get-Location).Path',
        cwd: cwdDir,
      }, 12);
      assert.equal(cwd.payload.status, 'done');
      assert.equal(cwd.payload.cwd.toLowerCase(), cwdDir.toLowerCase());
      assert.equal(cwd.payload.stdout.trim().toLowerCase(), cwdDir.toLowerCase());
    } finally {
      fs.rmSync(cwdDir, { recursive: true, force: true });
    }

    const missingCwd = await toolCall(base, tokens.access_token, 'wsh', {
      cmd: 'Get-Date',
      cwd: path.join(stateDir, 'missing-directory'),
    }, 13);
    assert.equal(missingCwd.result.isError, true);
    assert.match(missingCwd.text, /Working directory does not exist/);

    // Output cap.
    const huge = await toolCall(base, tokens.access_token, 'wsh', { cmd: "Write-Output ('x' * 50000)" }, 14);
    assert.equal(huge.payload.status, 'done');
    assert.equal(huge.payload.stdout_truncated, true);
    assert.ok(huge.payload.stdout.length <= 32768, `stdout length ${huge.payload.stdout.length}`);
    assert.ok(huge.payload.stdout_bytes >= 50000);

    // Long-running job, polling, and stop.
    const longStart = await toolCall(base, tokens.access_token, 'wsh', {
      cmd: "Start-Sleep -Milliseconds 3500; Write-Output 'late-done'",
    }, 15);
    assert.equal(longStart.payload.status, 'running');
    const longId = longStart.payload.id;
    assert.ok(longId);
    const longDone = await waitForJobDone(base, tokens.access_token, longId);
    assert.notEqual(longDone.payload.status, 'running');
    assert.equal(longDone.payload.status, 'done');
    assert.match(longDone.payload.stdout, /late-done/);

    const stopStart = await toolCall(base, tokens.access_token, 'wsh', { cmd: 'Start-Sleep -Seconds 30' }, 16);
    assert.equal(stopStart.payload.status, 'running');
    const stopped = await toolCall(base, tokens.access_token, 'wstop', { id: stopStart.payload.id }, 17);
    assert.equal(stopped.payload.status, 'stopped');

    const listedJobs = await toolCall(base, tokens.access_token, 'wjob', {}, 18);
    assert.ok(Array.isArray(listedJobs.payload.jobs));
    assert.ok(listedJobs.payload.jobs.some((job) => job.id === longId));

    // Unknown job and refused authentication.
    const unknownJob = await toolCall(base, tokens.access_token, 'wjob', { id: 'junknown' }, 19);
    assert.equal(unknownJob.result.isError, true);
    assert.match(unknownJob.text, /Unknown job id/);

    const badToken = await fetch(mcpUrl, { method: 'HEAD', headers: { authorization: 'Bearer not-a-real-token' } });
    assert.equal(badToken.status, 401);

    // New access token from refresh works for HEAD.
    const refreshedHead = await fetch(mcpUrl, { method: 'HEAD', headers: { authorization: `Bearer ${refreshed.body.access_token}` } });
    assert.equal(refreshedHead.status, 200);
    const publicHead = await fetch(mcpUrl, { method: 'HEAD', headers: { authorization: `Bearer ${publicAccessToken}` } });
    assert.equal(publicHead.status, 200);
    const geminiHead = await fetch(mcpUrl, { method: 'HEAD', headers: { authorization: `Bearer ${geminiAccessToken}` } });
    assert.equal(geminiHead.status, 200);

    const audit = fs.readFileSync(path.join(stateDir, 'audit.jsonl'), 'utf8');
    assert.match(audit, /"event":"start"/);
    assert.match(audit, /"event":"finish"/);
    assert.match(audit, /"event":"stop"/);

    // No leftover active jobs at the end.
    const finalJobs = await toolCall(base, tokens.access_token, 'wjob', {}, 20);
    assert.equal(finalJobs.payload.jobs.filter((job) => job.status === 'running').length, 0);

    running = false;
  } catch (error) {
    const captured = logs();
    console.error('--- server stdout ---');
    console.error(captured.stdout);
    console.error('--- server stderr ---');
    console.error(captured.stderr);
    console.error('--- test state dir ---', stateDir);
    throw error;
  } finally {
    await stopServer(child);
    running = false;
    if (!process.env.LS_MCP_KEEP_TEST_STATE) {
      try { fs.rmSync(stateDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
});

test('local-shell-mcp-for-web exposes file tools with isolated OAuth', async () => {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const oldMcpUrl = `${base}${PUBLIC_PATH}`;
  const webMcpUrl = `${base}${FOR_WEB_PATH}`;
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-shell-mcp-web-state-'));
  const fileBase = fs.mkdtempSync(path.join(os.tmpdir(), 'local-shell-mcp-web-files-'));
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-shell-mcp-web-outside-'));
  const imageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-shell-mcp-web-images-'));
  const { child, ready, logs } = startServer({
    port,
    stateDir,
    publicBase: base,
    forWebPath: FOR_WEB_PATH,
    env: { LOCAL_SHELL_MCP_CWD: fileBase },
  });
  try {
    const info = await ready;
    assert.equal(info.public_url, oldMcpUrl);
    assert.deepEqual(info.tools, ['wsh', 'wjob', 'wstop']);
    assert.equal(info.for_web_url, webMcpUrl);
    assert.equal(info.for_web_path, FOR_WEB_PATH);
    assert.deepEqual(info.for_web_tools, ['wsh', 'wjob', 'wstop', 'read', 'write', 'edit', 'read_image']);

    const ownerCode = fs.readFileSync(path.join(stateDir, 'owner.txt'), 'utf8').trim();

    // Old metadata remains unchanged; the new endpoint has its own resources.
    const oldPrm = await (await fetch(`${base}/.well-known/oauth-protected-resource`)).json();
    assert.equal(oldPrm.resource, oldMcpUrl);
    assert.deepEqual(oldPrm.authorization_servers, [base]);
    const oldAs = await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json();
    assert.equal(oldAs.issuer, base);

    const webPrmRes = await fetch(`${base}/.well-known/oauth-protected-resource${FOR_WEB_PATH}`);
    assert.equal(webPrmRes.status, 200);
    const webPrm = await webPrmRes.json();
    assert.equal(webPrm.resource, webMcpUrl);
    assert.deepEqual(webPrm.authorization_servers, [webMcpUrl]);
    for (const metadataUrl of [
      `${base}/.well-known/oauth-authorization-server${FOR_WEB_PATH}`,
      `${webMcpUrl}/.well-known/oauth-authorization-server`,
    ]) {
      const res = await fetch(metadataUrl);
      assert.equal(res.status, 200, metadataUrl);
      const metadata = await res.json();
      assert.equal(metadata.issuer, webMcpUrl);
      assert.equal(metadata.authorization_endpoint, `${webMcpUrl}/authorize`);
      assert.equal(metadata.token_endpoint, `${webMcpUrl}/token`);
      assert.equal(metadata.registration_endpoint, `${webMcpUrl}/register`);
    }

    const oldUnauth = await fetch(oldMcpUrl, { method: 'HEAD' });
    assert.equal(oldUnauth.status, 401);
    assert.ok((oldUnauth.headers.get('www-authenticate') || '').includes(`resource_metadata="${base}/.well-known/oauth-protected-resource${PUBLIC_PATH}"`));
    const webUnauth = await fetch(webMcpUrl, { method: 'HEAD' });
    assert.equal(webUnauth.status, 401);
    assert.ok((webUnauth.headers.get('www-authenticate') || '').includes(`resource_metadata="${base}/.well-known/oauth-protected-resource${FOR_WEB_PATH}"`));

    const oldGrant = await obtainToken(base, {
      ownerCode,
      redirectUri: `${base}/callback-old`,
      name: 'old endpoint test',
    });
    const webGrant = await obtainToken(base, {
      oauthBase: webMcpUrl,
      ownerCode,
      redirectUri: `${base}/callback-web`,
      name: 'web endpoint test',
      resource: webMcpUrl,
    });

    const oldState = JSON.parse(fs.readFileSync(path.join(stateDir, 'state.json'), 'utf8'));
    const webState = JSON.parse(fs.readFileSync(path.join(stateDir, 'state-for-web.json'), 'utf8'));
    assert.ok(oldState.clients.some((client) => client.clientId === oldGrant.client.client_id));
    assert.ok(!oldState.clients.some((client) => client.clientId === webGrant.client.client_id));
    assert.ok(webState.clients.some((client) => client.clientId === webGrant.client.client_id));
    assert.ok(!webState.clients.some((client) => client.clientId === oldGrant.client.client_id));
    assert.match(webGrant.approvalHtml, /此入口还可以读写本机文件。/);
    assert.doesNotMatch(oldGrant.approvalHtml, /此入口还可以读写本机文件。/);

    // A client with a registered Google user-bound callback accepts another
    // ID in the same family, while other callback shapes remain exact.
    const googleCallbackClient = await registerClient(base, {
      oauthBase: webMcpUrl,
      method: 'client_secret_post',
      redirectUri: 'https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-96976a09be11a6fcfd780770',
      name: 'Google wildcard check',
    });
    assert.equal(googleCallbackClient.res.status, 201, JSON.stringify(googleCallbackClient.body));
    const wildcardAuth = await authorize(base, {
      oauthBase: webMcpUrl,
      clientId: googleCallbackClient.body.client_id,
      redirectUri: 'https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-0123456789abcdef01234567',
      verifier: randomVerifier(),
      resource: webMcpUrl,
    });
    assert.equal(wildcardAuth.res.status, 302);
    assert.ok(wildcardAuth.txn);

    const wrongFamilyUrl = new URL(`${webMcpUrl}/authorize`);
    wrongFamilyUrl.searchParams.set('response_type', 'code');
    wrongFamilyUrl.searchParams.set('client_id', googleCallbackClient.body.client_id);
    wrongFamilyUrl.searchParams.set('redirect_uri', 'https://oauth-redirect.googleusercontent.com/a/user_bound_custom-mcp-0123456789abcdef01234567');
    wrongFamilyUrl.searchParams.set('scope', 'local-shell');
    wrongFamilyUrl.searchParams.set('resource', webMcpUrl);
    wrongFamilyUrl.searchParams.set('code_challenge', sha256Base64Url(randomVerifier()));
    wrongFamilyUrl.searchParams.set('code_challenge_method', 'S256');
    wrongFamilyUrl.searchParams.set('state', 'test-state');
    const wrongFamily = await fetch(wrongFamilyUrl, { redirect: 'manual' });
    assert.equal(wrongFamily.status, 400);

    // Tokens and clients cannot cross between the two OAuth instances.
    const webTokenAtOld = await fetch(oldMcpUrl, {
      method: 'HEAD',
      headers: { authorization: `Bearer ${webGrant.tokens.access_token}` },
    });
    assert.equal(webTokenAtOld.status, 401);
    const oldTokenAtWeb = await fetch(webMcpUrl, {
      method: 'HEAD',
      headers: { authorization: `Bearer ${oldGrant.tokens.access_token}` },
    });
    assert.equal(oldTokenAtWeb.status, 401);
    const oldHead = await fetch(oldMcpUrl, {
      method: 'HEAD',
      headers: { authorization: `Bearer ${oldGrant.tokens.access_token}` },
    });
    assert.equal(oldHead.status, 200);
    const webHead = await fetch(webMcpUrl, {
      method: 'HEAD',
      headers: { authorization: `Bearer ${webGrant.tokens.access_token}` },
    });
    assert.equal(webHead.status, 200);
    const webRefreshAtOld = await refreshToken(base, {
      clientId: webGrant.client.client_id,
      clientSecret: webGrant.clientSecret,
      refreshToken: webGrant.tokens.refresh_token,
    });
    assert.equal(webRefreshAtOld.res.status, 401);
    assert.equal(webRefreshAtOld.body.error, 'invalid_client');

    // Each endpoint advertises its own tools and instructions.
    const oldInitialize = await rpc(base, oldGrant.tokens.access_token, 'initialize', {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'old-test', version: '1.0.0' },
    }, { id: 1 });
    assert.equal(oldInitialize.res.status, 200, oldInitialize.text);
    assert.match(oldInitialize.body.result.instructions, /wsh/);
    assert.doesNotMatch(oldInitialize.body.result.instructions, /read_image/);
    await rpc(base, oldGrant.tokens.access_token, 'notifications/initialized', undefined, { isNotification: true });
    const oldList = await rpc(base, oldGrant.tokens.access_token, 'tools/list', {}, { id: 2 });
    assert.equal(oldList.res.status, 200, oldList.text);
    assert.deepEqual(oldList.body.result.tools.map((tool) => tool.name).sort(), ['wjob', 'wsh', 'wstop']);

    const webInitialize = await rpc(base, webGrant.tokens.access_token, 'initialize', {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'web-test', version: '1.0.0' },
    }, { id: 3, endpointPath: FOR_WEB_PATH });
    assert.equal(webInitialize.res.status, 200, webInitialize.text);
    assert.match(webInitialize.body.result.instructions, /read_image/);
    await rpc(base, webGrant.tokens.access_token, 'notifications/initialized', undefined, {
      isNotification: true,
      endpointPath: FOR_WEB_PATH,
    });
    const webList = await rpc(base, webGrant.tokens.access_token, 'tools/list', {}, {
      id: 4,
      endpointPath: FOR_WEB_PATH,
    });
    assert.equal(webList.res.status, 200, webList.text);
    const webTools = webList.body.result.tools;
    assert.deepEqual(
      webTools.map((tool) => tool.name).sort(),
      ['wsh', 'wjob', 'wstop', 'read', 'write', 'edit', 'read_image'].sort(),
    );
    const webToolMap = Object.fromEntries(webTools.map((tool) => [tool.name, tool]));
    assert.equal(webToolMap.read.annotations.readOnlyHint, true);
    assert.equal(webToolMap.read_image.annotations.readOnlyHint, true);
    assert.equal(webToolMap.write.annotations.destructiveHint, true);
    assert.equal(webToolMap.edit.annotations.destructiveHint, true);

    const webCall = (name, args, id) => toolCall(base, webGrant.tokens.access_token, name, args, id, {
      endpointPath: FOR_WEB_PATH,
    });

    const webShell = await webCall('wsh', { cmd: "Write-Output 'web-shell-ok'" }, 10);
    assert.equal(webShell.result.isError, undefined);
    assert.equal(webShell.payload.status, 'done');
    assert.match(webShell.payload.stdout, /web-shell-ok/);

    // File tools use the default working directory for relative paths.
    const content = 'alpha\nbeta\ngamma';
    const written = await webCall('write', { path: 'nested/hello.txt', content }, 11);
    assert.equal(written.result.isError, undefined);
    const writtenPath = path.join(fileBase, 'nested', 'hello.txt');
    assert.equal(written.payload.path.toLowerCase(), writtenPath.toLowerCase());
    assert.equal(written.payload.bytes, Buffer.byteLength(content, 'utf8'));
    assert.equal(fs.readFileSync(writtenPath, 'utf8'), content);

    const readAll = await webCall('read', { path: 'nested/hello.txt' }, 12);
    assert.equal(readAll.result.isError, undefined);
    assert.equal(readAll.payload.content, content);
    assert.equal(readAll.payload.start_line, 1);
    assert.equal(readAll.payload.end_line, 3);
    assert.equal(readAll.payload.total_lines, 3);
    assert.equal(readAll.payload.truncated, false);

    const readPage = await webCall('read', { path: 'nested/hello.txt', start_line: 2, line_count: 1 }, 13);
    assert.equal(readPage.payload.content, 'beta');
    assert.equal(readPage.payload.start_line, 2);
    assert.equal(readPage.payload.end_line, 2);
    assert.equal(readPage.payload.truncated, true);

    const readLimited = await webCall('read', { path: 'nested/hello.txt', max_chars: 4 }, 14);
    assert.equal(readLimited.payload.content, 'alph');
    assert.equal(readLimited.payload.truncated, true);

    const readBeyond = await webCall('read', { path: 'nested/hello.txt', start_line: 4 }, 15);
    assert.equal(readBeyond.result.isError, true);
    assert.match(readBeyond.text, /exceeds total_lines/);

    // Absolute paths outside the working directory are allowed; large writes
    // also exercise the raised request-body limit.
    const outsidePath = path.join(outsideDir, 'big.txt');
    const bigContent = 'x'.repeat(600 * 1024);
    const bigWrite = await webCall('write', { path: outsidePath, content: bigContent }, 16);
    assert.equal(bigWrite.result.isError, undefined);
    assert.equal(bigWrite.payload.bytes, Buffer.byteLength(bigContent, 'utf8'));
    assert.equal(bigWrite.payload.path.toLowerCase(), outsidePath.toLowerCase());
    assert.equal(fs.readFileSync(outsidePath, 'utf8'), bigContent);
    const outsideRead = await webCall('read', { path: outsidePath, line_count: 1, max_chars: 20 }, 17);
    assert.equal(outsideRead.result.isError, undefined);
    assert.equal(outsideRead.payload.content, 'x'.repeat(20));
    assert.equal(outsideRead.payload.path.toLowerCase(), outsidePath.toLowerCase());

    const overwrite = await webCall('write', { path: 'nested/hello.txt', content: 'replaced' }, 18);
    assert.equal(overwrite.result.isError, undefined);
    assert.equal(fs.readFileSync(writtenPath, 'utf8'), 'replaced');

    // Exact edit with unique match, preserving BOM and CRLF line endings.
    const editPath = path.join(fileBase, 'nested', 'edit.txt');
    fs.writeFileSync(editPath, '\uFEFFline1\r\nline2\r\nline3\r\n', 'utf8');
    const edited = await webCall('edit', {
      path: 'nested/edit.txt',
      old_string: 'line2\nline3',
      new_string: 'line2\nchanged',
    }, 19);
    assert.equal(edited.result.isError, undefined);
    assert.equal(edited.payload.matches, 1);
    const editedContent = '\uFEFFline1\r\nline2\r\nchanged\r\n';
    assert.equal(fs.readFileSync(editPath, 'utf8'), editedContent);

    const ambiguous = await webCall('edit', {
      path: 'nested/edit.txt',
      old_string: 'line',
      new_string: 'L',
    }, 20);
    assert.equal(ambiguous.result.isError, true);
    assert.match(ambiguous.text, /matched more than once/);
    const missing = await webCall('edit', {
      path: 'nested/edit.txt',
      old_string: 'not-present',
      new_string: 'x',
    }, 21);
    assert.equal(missing.result.isError, true);
    assert.match(missing.text, /not found/);
    assert.equal(fs.readFileSync(editPath, 'utf8'), editedContent);

    // read_image returns small images unchanged, and resizes/compresses large images.
    const smallPngPath = path.join(imageDir, 'small.png');
    const smallPng = await sharp({
      create: { width: 80, height: 40, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } },
    }).png().toBuffer();
    fs.writeFileSync(smallPngPath, smallPng);
    const smallResult = await webCall('read_image', { path: smallPngPath }, 22);
    assert.equal(smallResult.result.isError, undefined);
    assert.deepEqual(smallResult.result.content.map((item) => item.type), ['image', 'text']);
    const smallImage = parseImageResult(smallResult.result);
    assert.equal(smallImage.image.mimeType, 'image/png');
    assert.equal(Buffer.from(smallImage.image.data, 'base64').equals(smallPng), true);
    assert.equal(smallImage.metadata.compressed, false);
    assert.equal(smallImage.metadata.width, 80);
    assert.equal(smallImage.metadata.height, 40);
    assert.equal(smallImage.metadata.path.toLowerCase(), smallPngPath.toLowerCase());

    const largePngPath = path.join(imageDir, 'large.png');
    const largePng = await sharp({
      create: { width: 2400, height: 1600, channels: 3, background: { r: 20, g: 100, b: 200 } },
    }).png().toBuffer();
    fs.writeFileSync(largePngPath, largePng);
    const largeResult = await webCall('read_image', { path: largePngPath }, 23);
    assert.equal(largeResult.result.isError, undefined);
    const largeImage = parseImageResult(largeResult.result);
    assert.equal(largeImage.image.mimeType, 'image/webp');
    assert.equal(largeImage.metadata.compressed, true);
    assert.equal(largeImage.metadata.originalWidth, 2400);
    assert.equal(largeImage.metadata.originalHeight, 1600);
    assert.equal(largeImage.metadata.width, 2048);
    assert.ok(largeImage.metadata.height <= 2048);
    assert.ok(largeImage.metadata.bytes <= 20 * 1024 * 1024);

    const noisyPath = path.join(imageDir, 'noisy.png');
    const noisyPng = await sharp(crypto.randomBytes(700 * 700 * 3), {
      raw: { width: 700, height: 700, channels: 3 },
    }).png({ compressionLevel: 0 }).toBuffer();
    assert.ok(noisyPng.length > 1024 * 1024, `expected >1 MiB noisy PNG, got ${noisyPng.length}`);
    fs.writeFileSync(noisyPath, noisyPng);
    const noisyResult = await webCall('read_image', { path: noisyPath }, 24);
    assert.equal(noisyResult.result.isError, undefined);
    const noisyImage = parseImageResult(noisyResult.result);
    assert.equal(noisyImage.image.mimeType, 'image/webp');
    assert.equal(noisyImage.metadata.compressed, true);
    assert.equal(noisyImage.metadata.width, 700);
    assert.equal(noisyImage.metadata.height, 700);

    const unsupportedPath = path.join(imageDir, 'not-image.txt');
    fs.writeFileSync(unsupportedPath, 'not an image', 'utf8');
    const unsupported = await webCall('read_image', { path: unsupportedPath }, 25);
    assert.equal(unsupported.result.isError, true);
    assert.match(unsupported.text, /unsupported or unrecognized image format/);
  } catch (error) {
    const captured = logs();
    console.error('--- server stdout ---');
    console.error(captured.stdout);
    console.error('--- server stderr ---');
    console.error(captured.stderr);
    console.error('--- test state dir ---', stateDir);
    throw error;
  } finally {
    await stopServer(child);
    if (!process.env.LS_MCP_KEEP_TEST_STATE) {
      for (const dir of [stateDir, fileBase, outsideDir, imageDir]) {
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
      }
    }
  }
});

test('OAuth failures are logged with timestamps without --debug', async () => {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-shell-mcp-oauth-log-'));
  const { child, ready, logs } = startServer({ port, stateDir, publicBase: base, debug: false });
  try {
    await ready;
    const res = await fetch(`${base}/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: 'missing-client',
        client_secret: 'not-a-secret',
        refresh_token: 'not-a-token',
      }).toString(),
    });
    assert.equal(res.status, 401);
    assert.equal((await res.json()).error, 'invalid_client');

    const failureLine = await waitFor(() => {
      const lines = logs().stderr.split(/\r?\n/).filter((line) => line.includes('token client authentication failed'));
      return lines.length > 0 ? lines[lines.length - 1] : null;
    }, { timeoutMs: 5000 });
    assert.ok(failureLine, `expected OAuth failure log; stderr=${logs().stderr}`);
    assert.match(failureLine, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z /);
    assert.match(failureLine, /client=missing-client/);
  } catch (error) {
    const captured = logs();
    console.error('--- server stdout ---');
    console.error(captured.stdout);
    console.error('--- server stderr ---');
    console.error(captured.stderr);
    throw error;
  } finally {
    await stopServer(child);
    if (!process.env.LS_MCP_KEEP_TEST_STATE) {
      try { fs.rmSync(stateDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
});

test('Funnel child restarts with backoff after exiting', async () => {
  const port = await freePort();
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-shell-mcp-funnel-'));
  const { child, ready, logs } = startServer({
    port,
    stateDir,
    publicBase: 'https://funnel-test.invalid',
    debug: false,
    extraArgs: ['--funnel', '--tailscale', process.execPath],
  });
  try {
    const info = await ready;
    assert.equal(info.funnel, true);

    const stderr = await waitFor(() => {
      const text = logs().stderr;
      return text.includes('restarting in 5s (attempt 2)') ? text : null;
    }, { timeoutMs: 15000 });
    assert.ok(stderr, `expected Funnel restart logs; stderr=${logs().stderr}`);
    assert.match(stderr, /restarting in 2s \(attempt 1\)/);
    assert.match(stderr, /restarting in 5s \(attempt 2\)/);
    assert.match(stderr, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z \[local-shell-mcp\] Funnel process exited/m);
  } catch (error) {
    const captured = logs();
    console.error('--- server stdout ---');
    console.error(captured.stdout);
    console.error('--- server stderr ---');
    console.error(captured.stderr);
    throw error;
  } finally {
    await stopServer(child);
    if (!process.env.LS_MCP_KEEP_TEST_STATE) {
      try { fs.rmSync(stateDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
});
