import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function getDefaultSkillDirs() {
  const envDirs = process.env.LOCAL_SHELL_MCP_SKILLS_DIRS;
  if (envDirs && envDirs.trim()) {
    return envDirs
      .split(path.delimiter)
      .map((d) => d.trim())
      .filter(Boolean);
  }
  return [path.join(os.homedir(), '.agents', 'skills')];
}

export function parseSkillFrontmatter(rawText, fallbackName) {
  const text = String(rawText || '').replace(/\r\n?/g, '\n');
  let name = fallbackName;
  let description = '';

  const fmMatch = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text);
  if (fmMatch) {
    const lines = fmMatch[1].split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const nameMatch = /^name:\s*(.+)$/.exec(line);
      if (nameMatch) {
        const parsed = nameMatch[1].trim().replace(/^["']|["']$/g, '');
        if (parsed) name = parsed;
        continue;
      }
      const descMatch = /^description:\s*(.*)$/.exec(line);
      if (descMatch) {
        const val = descMatch[1].trim();
        if (val === '>-' || val === '>' || val === '|' || val === '|-') {
          const collected = [];
          while (i + 1 < lines.length && /^[ \t]+/.test(lines[i + 1])) {
            i += 1;
            collected.push(lines[i].trim());
          }
          description = collected.join(' ').trim();
        } else {
          description = val.replace(/^["']|["']$/g, '');
        }
      }
    }
  }

  return { name, description };
}

export function scanLocalSkills(dirs = getDefaultSkillDirs()) {
  const seen = new Set();
  const skills = [];

  for (const dir of dirs) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      const subDir = path.join(dir, entry.name);
      let isDir = entry.isDirectory();
      if (!isDir && entry.isSymbolicLink()) {
        try {
          isDir = fs.statSync(subDir).isDirectory();
        } catch {
          isDir = false;
        }
      }
      if (!isDir) continue;

      const skillPath = path.join(subDir, 'SKILL.md');
      let raw;
      try {
        raw = fs.readFileSync(skillPath, 'utf8');
      } catch {
        continue;
      }

      const { name, description } = parseSkillFrontmatter(raw, entry.name);
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);

      skills.push({
        name,
        description,
        path: skillPath,
      });
    }
  }

  skills.sort((a, b) => a.name.localeCompare(b.name));
  return skills;
}

export function isDirectLoopbackSkillRequest(req, port) {
  const remote = String(req?.socket?.remoteAddress || '');
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remote)) return false;

  const headers = req?.headers || {};
  const host = String(headers.host || '').toLowerCase();
  const allowedLocalHosts = new Set([
    `127.0.0.1:${port}`,
    `localhost:${port}`,
    `[::1]:${port}`,
  ]);
  if (!allowedLocalHosts.has(host)) return false;

  const proxyHeaders = [
    'x-forwarded-for',
    'x-forwarded-host',
    'x-forwarded-proto',
    'forwarded',
    'tailscale-user-login',
    'tailscale-user-name',
  ];
  for (const h of proxyHeaders) {
    if (headers[h]) return false;
  }

  return true;
}