// The Windows branches of server/platform.js, exercised on any OS by passing platform/env explicitly.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { binaryDirs, binaryNames, cmdLine, defaultShell, findBinary, isInside, killTree, launchSpec, quoteCmdArg, quoteWinArg, readCmdShim, samePath } from '../server/platform.js';
import { canInstallHere } from '../server/installer.js';

const WIN = { platform: 'win32' };

// The exact text npm's cmd-shim writes for a package bin with a `#!/usr/bin/env node` shebang (e.g. claude.cmd).
const NODE_SHIM = '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\n'
  + 'IF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n  SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\n\r\n'
  + 'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*\r\n';
// ... and for a bin that is a native program.
const EXE_SHIM = '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n"%dp0%\\node_modules\\some-tool\\bin\\tool.exe"   %*\r\n';
const NPM_DIR = 'C:\\Users\\Ann\\AppData\\Roaming\\npm';
const shimFs = (text, nodeExe = false) => ({ readFile: () => text, exists: () => nodeExe, execPath: 'C:\\Program Files\\nodejs\\node.exe' });

test('posix: names, launch and kill are unchanged', () => {
  assert.deepEqual(binaryNames('claude', { platform: 'darwin' }), ['claude']);
  assert.deepEqual(launchSpec('/usr/local/bin/claude', ['-p', 'a "b"\nc'], { platform: 'linux' }), { file: '/usr/local/bin/claude', args: ['-p', 'a "b"\nc'], options: {}, viaCmd: false });
  const calls = [];
  killTree({ pid: 5, kill: (s) => calls.push(s) }, 'SIGKILL', { platform: 'darwin' });
  assert.deepEqual(calls, ['SIGKILL']);
  const dirs = binaryDirs({ platform: 'darwin', env: { PATH: '/a:/b' }, home: '/Users/ann', execPath: '/x/bin/node' });
  assert.deepEqual(dirs.slice(0, 3), ['/a', '/b', '/x/bin']);
  assert.ok(dirs.includes('/opt/homebrew/bin'));
});

test('windows: PATHEXT decides the names; the bare sh shim and .ps1 are never picked', () => {
  assert.deepEqual(binaryNames('claude', { ...WIN, env: {} }), ['claude.com', 'claude.exe', 'claude.bat', 'claude.cmd']);
  assert.deepEqual(binaryNames('codex', { ...WIN, env: { PATHEXT: '.COM;.EXE;.BAT;.CMD;.VBS;.JS;.WSH;.MSC' } }), ['codex.com', 'codex.exe', 'codex.bat', 'codex.cmd']);
  assert.deepEqual(binaryNames('claude', { ...WIN, env: { PATHEXT: '.EXE;.CMD;.PS1' } }), ['claude.exe', 'claude.cmd']);
  assert.deepEqual(binaryNames('C:\\tools\\claude.CMD', WIN), ['C:\\tools\\claude.CMD']); // already has an extension
  const dirs = binaryDirs({ ...WIN, env: { PATH: 'C:\\a;C:\\b', APPDATA: 'C:\\Users\\Ann\\AppData\\Roaming' }, home: 'C:\\Users\\Ann' });
  assert.deepEqual(dirs.slice(0, 2), ['C:\\a', 'C:\\b']);
  assert.ok(dirs.some((d) => d.endsWith(path.join('Roaming', 'npm'))), 'searches %APPDATA%\\npm');
  assert.ok(!dirs.includes('/opt/homebrew/bin'));
});

test('windows: findBinary finds claude.cmd next to the extension-less sh script npm also writes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'delta-win-bin-'));
  try {
    fs.writeFileSync(path.join(dir, 'claude'), '#!/bin/sh\n'); // npm's sh shim: not runnable on Windows
    fs.writeFileSync(path.join(dir, 'claude.ps1'), '');
    assert.equal(findBinary('claude', undefined, { ...WIN, env: { PATH: dir }, home: dir }), null);
    fs.writeFileSync(path.join(dir, 'claude.cmd'), NODE_SHIM); // no execute bit needed on Windows
    assert.equal(findBinary('claude', undefined, { ...WIN, env: { PATH: dir }, home: dir }), path.join(dir, 'claude.cmd'));
    assert.equal(findBinary('claude', path.join(dir, 'claude'), { ...WIN, env: {} }), path.join(dir, 'claude.cmd'), 'CLAUDE_BIN without extension');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('windows: npm shims run as node <script> (no cmd.exe), native shims run the .exe', () => {
  assert.deepEqual(readCmdShim(`${NPM_DIR}\\claude.cmd`, shimFs(NODE_SHIM)), { file: 'C:\\Program Files\\nodejs\\node.exe', args: [`${NPM_DIR}\\node_modules\\@anthropic-ai\\claude-code\\cli.js`] });
  assert.equal(readCmdShim(`${NPM_DIR}\\claude.cmd`, shimFs(NODE_SHIM, true)).file, `${NPM_DIR}\\node.exe`);
  assert.deepEqual(readCmdShim(`${NPM_DIR}\\tool.cmd`, shimFs(EXE_SHIM)), { file: `${NPM_DIR}\\node_modules\\some-tool\\bin\\tool.exe`, args: [] });
  assert.equal(readCmdShim('C:\\x\\npm.cmd', shimFs('"%NODE_EXE%" "%NPM_CLI_JS%" %*')), null);

  const prompt = 'fix "login" & 100% of\nthe | tests';
  const l = launchSpec(`${NPM_DIR}\\claude.cmd`, ['-p', prompt], { ...WIN, ...shimFs(NODE_SHIM) });
  assert.equal(l.viaCmd, false);
  assert.deepEqual(l.args.slice(-2), ['-p', prompt], 'the prompt is passed untouched, newline included');
  const exe = launchSpec('C:\\bin\\agy.exe', ['-p', prompt], WIN);
  assert.deepEqual([exe.file, exe.args, exe.viaCmd], ['C:\\bin\\agy.exe', ['-p', prompt], false]);
});

test('windows: other batch files go through cmd.exe with every metacharacter escaped twice', () => {
  assert.equal(quoteCmdArg('a b'), '^^^"a^^^ b^^^"');
  assert.equal(quoteCmdArg('%PATH%'), '^^^"^^^%PATH^^^%^^^"'); // reads as the undefined variable "PATH^^^": not expanded
  assert.equal(quoteCmdArg('%PATH:~0,5%'), '^^^"^^^%PATH^^^:~0^^^,5^^^%^^^"');
  assert.equal(quoteCmdArg('x & calc'), '^^^"x^^^ ^^^&^^^ calc^^^"');
  assert.equal(quoteCmdArg('say "hi"'), '^^^"say^^^ \\^^^"hi\\^^^"^^^"'); // MSVCRT \" inside, then escaped for cmd
  assert.equal(quoteCmdArg('C:\\dir\\'), '^^^"C^^^:\\dir\\\\^^^"'); // a trailing backslash is doubled before the closing quote
  assert.equal(quoteCmdArg('^!'), '^^^"^^^^^^^!^^^"');
  assert.throws(() => quoteCmdArg('two\nlines'), /line break/);
  assert.throws(() => cmdLine('C:\\x.cmd', ['y'.repeat(9000)]), /too long/);
  assert.equal(cmdLine('C:\\Program Files\\x.cmd', ['--version']), 'C:\\Program^ Files\\x.cmd ^^^"--version^^^"');

  const l = launchSpec('C:\\tools\\x.cmd', ['--version'], { ...WIN, env: { ComSpec: 'C:\\Windows\\system32\\cmd.exe' }, readFile: () => '@echo off\r\nfoo.exe %*\r\n' });
  assert.equal(l.viaCmd, true);
  assert.equal(l.file, 'C:\\Windows\\system32\\cmd.exe');
  assert.deepEqual(l.args, ['/d', '/s', '/c', '"C:\\tools\\x.cmd ^^^"--version^^^""']);
  assert.equal(l.options.windowsVerbatimArguments, true);
  assert.throws(() => launchSpec('C:\\tools\\x.cmd', ['a\nb'], { ...WIN, readFile: () => '' }), /line break/);
});

test('windows: arguments for a terminal command line follow the C runtime rules', () => {
  assert.equal(quoteWinArg('--session-id'), '--session-id');
  assert.equal(quoteWinArg(''), '""');
  assert.equal(quoteWinArg('"fix the login"'), '"\\"fix the login\\""');
  assert.equal(quoteWinArg('a\nb'), '"a\nb"');
  assert.equal(quoteWinArg('C:\\my dir\\'), '"C:\\my dir\\\\"');
  assert.equal(quoteWinArg('say \\"hi'), '"say \\\\\\"hi"');
});

test('windows: stopping kills the whole process tree with taskkill', () => {
  const calls = [];
  const spawnImpl = (file, args) => { calls.push([file, ...args]); return { on() {} }; };
  killTree({ pid: 42, exitCode: null, kill() { throw new Error('not used'); } }, 'SIGTERM', { ...WIN, spawnImpl });
  assert.deepEqual(calls, [['taskkill', '/pid', '42', '/T', '/F']]);
  assert.equal(killTree({ pid: 42, exitCode: 0 }, 'SIGTERM', { ...WIN, spawnImpl }), false, 'already gone');
});

test('shell terminal: PowerShell on Windows (ignoring Git Bash $SHELL), $SHELL elsewhere', () => {
  const none = () => null;
  assert.deepEqual(defaultShell({ ...WIN, env: { SHELL: '/usr/bin/bash' }, find: (n) => (n === 'pwsh' ? 'C:\\pwsh\\pwsh.exe' : null) }), { file: 'C:\\pwsh\\pwsh.exe', args: ['-NoLogo'] });
  assert.deepEqual(defaultShell({ ...WIN, env: { ComSpec: 'C:\\Windows\\system32\\cmd.exe' }, find: none }), { file: 'C:\\Windows\\system32\\cmd.exe', args: [] });
  assert.deepEqual(defaultShell({ platform: 'darwin', env: { SHELL: '/bin/bash' } }), { file: '/bin/bash', args: ['-l'] });
  assert.deepEqual(defaultShell({ platform: 'linux', env: {}, exists: () => false }), { file: '/bin/sh', args: ['-l'] });
});

test('folders: Windows compares case-insensitively, posix does not', () => {
  assert.ok(isInside('c:\\users\\ann\\code', 'C:\\Users\\Ann', WIN));
  assert.ok(!isInside('C:\\Users\\Annie', 'C:\\Users\\Ann', WIN));
  assert.ok(samePath('C:\\Users\\Ann', 'c:\\users\\ann', WIN));
  assert.ok(!isInside('/Users/Ann/code', '/users/ann', { platform: 'darwin' }));
  assert.ok(isInside('/Users/ann/code', '/Users/ann', { platform: 'darwin' }));
});

test('installer: on Windows only npm installs are offered', () => {
  const npm = { install: 'npm i -g @openai/codex' };
  const curl = { install: 'curl -fsSL https://app.factory.ai/cli | sh' };
  assert.equal(canInstallHere(npm, 'win32'), true);
  assert.equal(canInstallHere(curl, 'win32'), false);
  assert.equal(canInstallHere({ install: 'brew install ollama' }, 'win32'), false);
  assert.equal(canInstallHere(curl, 'darwin'), true);
});
