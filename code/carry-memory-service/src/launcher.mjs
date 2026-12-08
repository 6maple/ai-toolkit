import { spawn } from 'node:child_process';
import { normalize } from 'node:path';

// Windows cmd wrappers require cmd.exe. Paths/arguments are local configuration
// and generated paths, never model text. Reject shell metacharacters.
function quote(value) {
  if (/[\x00-\x1f"&|<>^%!]/u.test(value)) throw new Error('Unsafe Windows command path or argument');
  return '"' + value + '"';
}
export function spawnDsh(command, args, options) {
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(command)) {
    const line = '"' + [normalize(command), ...args].map(quote).join(' ') + '"';
    return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', line], { ...options, windowsHide: true, windowsVerbatimArguments: true });
  }
  return spawn(command, args, { ...options, windowsHide: true });
}
