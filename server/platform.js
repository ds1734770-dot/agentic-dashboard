// Platform differences in one place: finding a command-line tool, starting it, stopping it, and comparing folders.
// On macOS and Linux every helper here does exactly what the code did before. The Windows branches exist because:
//   - tools are installed as `claude.cmd` / `codex.exe` (PATHEXT), mostly in %APPDATA%\npm, and X_OK means nothing;
//   - Node refuses to spawn a .cmd/.bat without a shell (CVE-2024-27980), and cmd.exe can't carry a newline or more
//     than ~8 KB in a command line, while our prompts are long and multi-line;
//   - there are no process groups or POSIX signals, so a stopped agent's children must be killed as a tree;
//   - paths are case-insensitive (C:\Users\Ann and c:\users\ann are the same folder).
// Every helper takes the platform/env as options so the Windows branches can be unit-tested on any machine.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const isWin = (platform) => platform === 'win32';
const RUNNABLE = new Set(['.com', '.exe', '.bat', '.cmd']);
const pathFor = (platform) => (isWin(platform) ? path.win32 : path.posix);

/**
 * Folders to search for a command-line tool, in order. Joins use the native `path` (path.win32 on a real Windows
 * machine), so the Windows branch can be tested against real folders on any OS; only the PATH delimiter follows `platform`.
 */
export function binaryDirs({ platform = process.platform, env = process.env, home = os.homedir(), execPath = process.execPath } = {}) {
  // `npm i -g` puts tools next to the node binary. That folder is not always on PATH
  // (e.g. when ~/.local/bin only holds symlinks to node/npm), so search it explicitly.
  const nodeDirs = [path.dirname(execPath)];
  try { nodeDirs.push(path.dirname(fs.realpathSync(execPath))); } catch { /* ignore */ }
  const pathDirs = isWin(platform) ? (env.PATH || env.Path || '').split(';') : (env.PATH || '').split(path.posix.delimiter);
  if (!isWin(platform)) {
    return [
      ...pathDirs,
      ...nodeDirs,
      path.join(home, '.local', 'bin'),
      path.join(home, '.claude', 'local'),
      path.join(home, '.npm-global', 'bin'),
      '/opt/homebrew/bin',
      '/usr/local/bin',
    ].filter(Boolean);
  }
  const appData = env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const local = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  return [
    ...pathDirs,
    ...nodeDirs,
    path.join(appData, 'npm'), // npm's default global folder on Windows
    path.join(home, '.local', 'bin'), // Claude Code's native installer (claude.exe)
    path.join(home, '.claude', 'local'),
    path.join(local, 'Microsoft', 'WinGet', 'Links'), // winget command aliases
    path.join(local, 'agy', 'bin'), // Antigravity CLI: where Google's install.ps1 puts agy.exe
    // Per-user app installs keep their command in a sub-folder of %LOCALAPPDATA%\Programs
    path.join(local, 'Programs', 'Ollama'),
    path.join(local, 'Programs', 'Microsoft VS Code', 'bin'),
    path.join(local, 'Programs', 'cursor', 'resources', 'app', 'bin'),
    path.join(local, 'Programs', 'Windsurf', 'bin'),
  ].filter(Boolean);
}

/**
 * The file names to try for `name` in one folder. On Windows a bare name only matches with a PATHEXT extension:
 * npm also writes an extension-less sh script and a .ps1 next to `claude.cmd`, and neither can be started directly.
 */
export function binaryNames(name, { platform = process.platform, env = process.env } = {}) {
  if (!isWin(platform)) return [name];
  // Only what CreateProcess / cmd.exe can start, in PATHEXT order. The default PATHEXT also lists .JS, .VBS, .WSF ...
  // (Windows Script Host) and some users add .PS1: a stray codex.js on PATH must not count as the tool.
  const exts = (env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').map((e) => e.trim().toLowerCase()).filter((e) => RUNNABLE.has(e));
  if (exts.includes(path.win32.extname(name).toLowerCase())) return [name];
  return exts.map((e) => name + e);
}

const usable = (platform) => (p) => {
  try {
    if (!isWin(platform)) fs.accessSync(p, fs.constants.X_OK); // Windows has no execute bit
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};

/** Find a command-line tool: explicit path from .env, else PATH plus a few usual install folders. */
export function findBinary(name, override, opts = {}) {
  const { platform = process.platform } = opts;
  const candidates = override
    ? binaryNames(override, opts) // CLAUDE_BIN=C:\...\claude also finds claude.cmd
    : binaryDirs(opts).flatMap((dir) => binaryNames(name, opts).map((n) => path.join(dir, n)));
  return candidates.find(usable(platform)) || null;
}

// ---------------------------------------------------------------- the PATH, as it is now

// A running program keeps the PATH it started with. An installer only changes the saved (registry) PATH, so on Windows a
// tool installed while Delta runs stays invisible until Delta restarts. Read the saved PATH again and add what is new.
// Base64 of UTF-8: the console code page would mangle a user name like "Srinivás".
const READ_SAVED_PATH = "$p = [Environment]::GetEnvironmentVariable('Path','User') + ';' + [Environment]::GetEnvironmentVariable('Path','Machine'); [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($p))";

function readSavedPath(env = process.env) {
  const ps = path.join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return new Promise((resolve) => {
    execFile(ps, ['-NoProfile', '-NonInteractive', '-Command', READ_SAVED_PATH], { windowsHide: true, timeout: 15_000 },
      (err, stdout) => resolve(err ? '' : Buffer.from(String(stdout).trim(), 'base64').toString('utf8')));
  });
}

let pathRead = null;
/** Windows: append folders that were added to the PATH since Delta started. Elsewhere: nothing to do. */
export function refreshPath({ platform = process.platform, env = process.env, read = readSavedPath } = {}) {
  if (!isWin(platform)) return Promise.resolve();
  pathRead ||= Promise.resolve(read(env)).then((saved) => {
    const key = Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'PATH';
    const have = String(env[key] || '').split(';').filter(Boolean);
    const seen = new Set(have.map((d) => d.replace(/\\+$/, '').toLowerCase()));
    for (const dir of String(saved || '').split(';')) {
      const id = dir.replace(/\\+$/, '').toLowerCase();
      if (id && !seen.has(id)) { seen.add(id); have.push(dir); }
    }
    env[key] = have.join(';');
  }).catch(() => { /* keep the PATH we have */ }).finally(() => { pathRead = null; });
  return pathRead;
}

// ---------------------------------------------------------------- starting a found program

const isBatch = (file) => /\.(cmd|bat)$/i.test(file);

/**
 * npm's Windows shims (`claude.cmd`, `codex.cmd`, `gemini.cmd` ...) only run `node <package script> %*`. Read the
 * script out of the shim so we can start node ourselves: no cmd.exe, so no quoting rules, no 8 KB limit, and
 * newlines in a prompt survive. Same pattern as npm's own read-cmd-shim. Returns null for anything else.
 */
export function readCmdShim(file, { readFile = fs.readFileSync, exists = fs.existsSync, execPath = process.execPath } = {}) {
  let text;
  try { text = String(readFile(file)); } catch { return null; }
  const m = text.match(/"%(?:~dp0|dp0%)\\([^"]+?)"\s+%\*/);
  if (!m) return null;
  const dir = path.win32.dirname(file);
  const target = path.win32.join(dir, m[1]);
  if (/\.(exe|com)$/i.test(target)) return { file: target, args: [] }; // a native program behind the shim
  // A node script: `"%_prog%" <flags from the shebang> "%dp0%\...\cli.js" %*`, where _prog is node.
  if (!/_prog=node"|^\s*node\s+"%~dp0/im.test(text)) return null;
  const flags = (text.match(/"%_prog%"\s+(.*?)\s*"%dp0%\\/)?.[1] || '').trim();
  if (flags && !/^[\w=.:-]+(?: [\w=.:-]+)*$/.test(flags)) return null;
  const localNode = path.win32.join(dir, 'node.exe'); // the shim prefers a node.exe next to it, as we do
  return { file: exists(localNode) ? localNode : execPath, args: [...(flags ? flags.split(' ') : []), target] };
}

/**
 * One argument as a Windows program's C runtime parses it (CommandLineToArgvW rules). node-pty's own quoting leaves an
 * argument like `"fix the login"` (quote at both ends, spaces inside) unquoted, which splits it into three.
 */
export function quoteWinArg(arg) {
  const s = String(arg);
  if (s && !/[\s"]/.test(s)) return s;
  return `"${s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"`;
}

// cmd.exe metacharacters (cross-spawn's set, plus ':' so `%PATH:~0,5%` substring syntax can't expand either).
const CMD_META = /([()\][%!^"`<>&|;, *?:])/g;

/**
 * One argument for `cmd.exe /d /s /c "<file> <args>"` running a batch file. First MSVCRT quoting (what the program
 * behind the batch file parses), then every cmd metacharacter is ^-escaped twice: cmd parses the /c line once, and the
 * batch file re-parses the line its `%*` expands into. With every quote escaped cmd never enters quote mode, and
 * every `%` is preceded by carets, so `%NAME%` reads as an undefined variable `NAME^^^` and is left alone.
 * Throws for what cmd.exe cannot carry at all: a line break ends the command, the rest would be lost.
 */
export function quoteCmdArg(arg) {
  const s = String(arg);
  if (/[\r\n\0]/.test(s)) throw new Error('This text has a line break, which Windows cmd.exe cannot pass to a .cmd program.');
  let q = s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1'); // MSVCRT: backslashes before a quote double
  q = `"${q}"`;
  return q.replace(CMD_META, '^$1').replace(CMD_META, '^$1');
}

/** The full /c line for a batch file and its arguments. */
export function cmdLine(file, args) {
  const line = [String(file).replace(/([()\][%!^"`<>&|;, *?])/g, '^$1'), ...args.map(quoteCmdArg)].join(' ');
  if (line.length > 8000) throw new Error('This command is too long for Windows cmd.exe (8 KB). Point the agent setting (e.g. CLAUDE_BIN) at its .exe or .js instead of the .cmd.');
  return line;
}

/**
 * How to start a found program: { file, args, options, viaCmd }. `options` are extra spawn options.
 * macOS/Linux: the program itself, unchanged. Windows: .exe directly; npm .cmd shims through node; any other .cmd/.bat
 * through `cmd.exe /d /s /c` with escaped arguments (viaCmd: true; args are then verbatim, already quoted).
 */
export function launchSpec(file, args = [], opts = {}) {
  const { platform = process.platform, env = process.env } = opts;
  if (!isWin(platform)) return { file, args, options: {}, viaCmd: false };
  const options = { windowsHide: true };
  if (!isBatch(file)) return { file, args, options, viaCmd: false };
  const shim = readCmdShim(file, opts);
  if (shim) return { file: shim.file, args: [...shim.args, ...args], options, viaCmd: false };
  const line = cmdLine(file, args);
  return { file: env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', `"${line}"`], options: { ...options, windowsVerbatimArguments: true }, viaCmd: true };
}

/** child_process.spawn for a found program (see launchSpec). Identical to spawn() on macOS/Linux. */
export function spawnProgram(file, args, options = {}) {
  const l = launchSpec(file, args);
  return spawn(l.file, l.args, { ...options, ...l.options });
}

/** child_process.execFile for a found program (see launchSpec). Identical to execFile() on macOS/Linux. */
export function execProgram(file, args, options, callback) {
  let l;
  try { l = launchSpec(file, args); } catch (err) { queueMicrotask(() => callback(err, '', '')); return null; }
  return execFile(l.file, l.args, { ...options, ...l.options }, callback);
}

/**
 * Stop a child process. macOS/Linux: child.kill(signal), as before. Windows: `taskkill /T /F` on the whole tree,
 * because the agent usually runs under node or cmd.exe and killing only that parent would leave the agent running.
 */
export function killTree(child, signal = 'SIGTERM', { platform = process.platform, spawnImpl = spawn } = {}) {
  if (!isWin(platform)) return child.kill(signal);
  if (!child?.pid || child.exitCode !== null && child.exitCode !== undefined) return false;
  try {
    spawnImpl('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => child.kill());
  } catch { child.kill(); }
  return true;
}

// ---------------------------------------------------------------- terminals

/** The program a plain "Shell" terminal starts. Windows: PowerShell 7, else Windows PowerShell, else cmd.exe. */
export function defaultShell({ platform = process.platform, env = process.env, find = findBinary, exists = fs.existsSync } = {}) {
  if (!isWin(platform)) return { file: env.SHELL || (exists('/bin/zsh') ? '/bin/zsh' : '/bin/sh'), args: ['-l'] };
  // $SHELL is ignored here: Git Bash sets it to /usr/bin/bash, which is not a Windows path.
  const ps = find('pwsh', undefined, { platform, env }) || find('powershell', undefined, { platform, env });
  return ps ? { file: ps, args: ['-NoLogo'] } : { file: env.ComSpec || 'cmd.exe', args: [] };
}

// ---------------------------------------------------------------- folders

/** Same folder? Windows compares case-insensitively. */
export function samePath(a, b, { platform = process.platform } = {}) {
  return isWin(platform) ? String(a).toLowerCase() === String(b).toLowerCase() : a === b;
}

/** Is `child` the folder `parent` or inside it? Windows compares case-insensitively. Both must be resolved paths. */
export function isInside(child, parent, { platform = process.platform } = {}) {
  const sep = pathFor(platform).sep;
  const [c, p] = isWin(platform) ? [String(child).toLowerCase(), String(parent).toLowerCase()] : [child, parent];
  return c === p || c.startsWith(p + sep);
}
