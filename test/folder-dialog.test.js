import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { parseWindowsPicker, pickFolder, windowsPickerArgs } from '../server/folderDialog.js';

test('the Windows dialog result is read back as UTF-8, cancel and failure too', () => {
  const name = 'C:\\Users\\Srini\\OneDrive\\Documents\\Été తెలుగు';
  assert.deepEqual(parseWindowsPicker(`PATH:${Buffer.from(name).toString('base64')}\r\n`), { path: name });
  assert.deepEqual(parseWindowsPicker('CANCELLED\r\n'), { cancelled: true });
  assert.deepEqual(parseWindowsPicker(''), { unsupported: true });
});

test('other systems fall back to the in-page folder list', async () => {
  assert.deepEqual(await pickFolder({ platform: 'linux' }), { unsupported: true });
});

test('the Windows dialog script is passed encoded, so no quoting can break it', () => {
  const args = windowsPickerArgs();
  assert.equal(args[args.length - 2], '-EncodedCommand');
  assert.match(Buffer.from(args[args.length - 1], 'base64').toString('utf16le'), /FOS_PICKFOLDERS/);
  assert.ok(args.includes('-STA'), 'COM dialogs need a single-threaded apartment');
});

// On a real Windows machine (CI windows-latest): compile the C# and load the dialog type, without showing it.
test('the Windows dialog script compiles in Windows PowerShell', { skip: process.platform !== 'win32' && 'Windows only', timeout: 60_000 }, async () => {
  const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const out = await new Promise((resolve, reject) => execFile(ps, windowsPickerArgs(), { env: { ...process.env, DELTA_PICK_DRYRUN: '1' }, windowsHide: true, timeout: 60_000 },
    (err, stdout, stderr) => (err ? reject(new Error(`${err.message}\n${stderr}`)) : resolve(stdout))));
  assert.match(out, /OK/);
});

// The standby picker (Delta keeps one ready so "New chat" opens at once) reads its start folder from the pipe.
test('a standing-by Windows picker takes the start folder when the click comes', { skip: process.platform !== 'win32' && 'Windows only', timeout: 60_000 }, async () => {
  const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const start = 'C:\\Users\\Été తెలుగు';
  const out = await new Promise((resolve, reject) => {
    const child = execFile(ps, windowsPickerArgs(), { env: { ...process.env, DELTA_PICK_WAIT: '1', DELTA_PICK_ECHO: '1' }, windowsHide: true, timeout: 60_000, encoding: 'utf8' },
      (err, stdout, stderr) => (err ? reject(new Error(`${err.message}\n${stderr}`)) : resolve(stdout)));
    setTimeout(() => child.stdin.end(`${Buffer.from(start).toString('base64')}\n`), 4000); // the click comes later, as it really does
  });
  assert.match(out, /START:C:\\Users\\/);
});
