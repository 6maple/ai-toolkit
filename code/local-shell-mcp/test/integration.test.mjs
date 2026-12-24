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

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BUNDLE = path.resolve(__dirname, '..', 'local-shell-mcp.mjs');
const PUBLIC_PATH = '/local-shell-mcp';

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

function startServer({ port, stateDir, publicBase }) {
  const child = spawn(
    process.execPath,
    [
      BUNDLE,
      '--public-base-url', publicBase,
      '--public-path', PUBLIC_PATH,
      '--port', String(port),
      '--state-dir', stateDir,
      '--sync-wait-ms', '2000',
      '--debug',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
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

async function registerClient(base, { method = 'client_secret_basic', redirectUri, name = 'local-shell-mcp integration' } = {}) {
  const res = await fetch(`${base}/register`, {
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

async function authorize(base, { clientId, redirectUri, verifier, scope = 'local-shell', resource, pkce = true }) {
  const url = new URL(`${base}/authorize`);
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

async function approve(base, txn, ownerCode) {
  return fetch(`${base}/oauth/approve`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ txn, owner_code: ownerCode }).toString(),
    redirect: 'manual',
  });
}

async function exchangeCode(base, { clientId, clientSecret, method, code, redirectUri, verifier }) {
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
  const res = await fetch(`${base}/token`, { method: 'POST', headers, body: form.toString() });
  return { res, body: await res.json() };
}

async function refreshToken(base, { clientId, clientSecret, refreshToken }) {
  const credentials = Buffer.from(`${clientId}:${clientSecret}`, 'utf8').toString('base64');
  const res = await fetch(`${base}/token`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      authorization: `Basic ${credentials}`,
    },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken }).toString(),
  });
  return { res, body: await res.json() };
}

async function rpc(base, token, method, params, { id, isNotification = false } = {}) {
  const payload = { jsonrpc: '2.0', method };
  if (!isNotification) payload.id = id ?? 1;
  if (params !== undefined) payload.params = params;
  const headers = {
    authorization: `Bearer ${token}`,
    accept: 'application/json, text/event-stream',
    'content-type': 'application/json',
  };
  if (method !== 'initialize') headers['mcp-protocol-version'] = '2025-11-25';
  const res = await fetch(`${base}${PUBLIC_PATH}`, { method: 'POST', headers, body: JSON.stringify(payload) });
  const text = await res.text();
  let body = null;
  if (text) {
    try { body = JSON.parse(text); } catch { body = text; }
  }
  return { res, body, text };
}

async function toolCall(base, token, name, args, id) {
  const result = await rpc(base, token, 'tools/call', { name, arguments: args }, { id });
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
