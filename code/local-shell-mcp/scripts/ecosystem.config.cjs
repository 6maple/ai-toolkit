const fs = require('node:fs')
const path = require('node:path')

const appRoot = path.resolve(__dirname, '..')
const envPath = path.join(appRoot, '.env.local')
const logsDirectory = path.join(appRoot, 'logs')

fs.mkdirSync(logsDirectory, { recursive: true })

function readEnvFile(file) {
  if (!fs.existsSync(file)) return {}
  const values = {}
  for (const rawLine of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const separator = line.indexOf('=')
    if (separator <= 0) continue
    const key = line.slice(0, separator).trim()
    let value = line.slice(separator + 1).trim()
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) values[key] = value
  }
  return values
}

const fileEnv = readEnvFile(envPath)
const valueOf = (key, fallback = '') => process.env[key] ?? fileEnv[key] ?? fallback

const publicBaseUrl = valueOf('LOCAL_SHELL_MCP_PUBLIC_BASE_URL')
if (!publicBaseUrl) {
  throw new Error(
    `LOCAL_SHELL_MCP_PUBLIC_BASE_URL is required in the environment or ${envPath}`
  )
}

const args = [
  '--public-base-url',
  publicBaseUrl,
  '--public-path',
  valueOf('LOCAL_SHELL_MCP_PUBLIC_PATH', '/local-shell-mcp'),
  '--port',
  valueOf('LOCAL_SHELL_MCP_PORT', '38475'),
]
const tailscale = valueOf('LOCAL_SHELL_MCP_TAILSCALE')
if (tailscale) args.push('--tailscale', tailscale)
const forWebPath = valueOf('LOCAL_SHELL_MCP_FOR_WEB_PATH')
if (forWebPath) args.push('--for-web-path', forWebPath)
if (/^(1|true|yes)$/i.test(valueOf('LOCAL_SHELL_MCP_WEB_ONLY'))) args.push('--web-only')
const syncWaitMs = valueOf('LOCAL_SHELL_MCP_SYNC_WAIT_MS')
if (syncWaitMs) args.push('--sync-wait-ms', syncWaitMs)
if (/^(1|true|yes)$/i.test(valueOf('LOCAL_SHELL_MCP_DEBUG'))) args.push('--debug')
args.push('--funnel')

module.exports = {
  apps: [
    {
      name: 'local-shell-mcp',
      script: path.join(appRoot, 'local-shell-mcp.mjs'),
      cwd: appRoot,
      interpreter: process.execPath,
      args,
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      min_uptime: 5000,
      exp_backoff_restart_delay: 1000,
      kill_timeout: 10000,
      out_file: path.join(logsDirectory, 'local-shell-mcp.out.log'),
      error_file: path.join(logsDirectory, 'local-shell-mcp.err.log'),
      merge_logs: true,
    },
  ],
}
