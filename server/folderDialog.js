import { execFile, spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

// The computer's own "choose a folder" window, opened on the computer that runs Delta.
//   macOS:   Finder's "choose folder" (osascript)
//   Windows: the Explorer-style folder dialog (IFileOpenDialog with FOS_PICKFOLDERS, the same window apps such as
//            WhatsApp or VS Code show), driven by Windows PowerShell 5.1, which every Windows 10/11 has.
// Resolves { path } | { cancelled: true } | { unsupported: true }.

// C# so the modern dialog is available in Windows PowerShell 5.1 (its FolderBrowserDialog is the old tree view).
// Only the vtable slots up to GetResult are declared; their order must match shobjidl.h.
const WIN_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Windows.Forms;
public static class DeltaFolderPicker {
  [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")] class FileOpenDialog {}
  [ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IFileDialog {
    [PreserveSig] int Show(IntPtr owner);
    void SetFileTypes(uint count, IntPtr specs);
    void SetFileTypeIndex(uint index);
    void GetFileTypeIndex(out uint index);
    void Advise(IntPtr events, out uint cookie);
    void Unadvise(uint cookie);
    void SetOptions(uint options);
    void GetOptions(out uint options);
    void SetDefaultFolder(IShellItem item);
    void SetFolder(IShellItem item);
    void GetFolder(out IShellItem item);
    void GetCurrentSelection(out IShellItem item);
    void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string name);
    void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string name);
    void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
    void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
    void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
    void GetResult(out IShellItem item);
  }
  [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellItem {
    void BindToHandler(IntPtr bc, ref Guid bhid, ref Guid riid, out IntPtr ppv);
    void GetParent(out IShellItem parent);
    void GetDisplayName(uint sigdn, [MarshalAs(UnmanagedType.LPWStr)] out string name);
    void GetAttributes(uint mask, out uint attributes);
    void Compare(IShellItem other, uint hint, out int order);
  }
  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
  static extern void SHCreateItemFromParsingName(string path, IntPtr bc, [MarshalAs(UnmanagedType.LPStruct)] Guid riid, out IShellItem item);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hwnd, int cmd);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);

  const uint FOS_PICKFOLDERS = 0x20, FOS_FORCEFILESYSTEM = 0x40, FOS_PATHMUSTEXIST = 0x800;
  const uint SIGDN_FILESYSPATH = 0x80058000;
  const int CANCELLED = unchecked((int)0x800704C7);

  // Returns the chosen folder, "" if cancelled.
  public static string Pick(string start, string title) {
    var dialog = (IFileDialog)new FileOpenDialog();
    dialog.SetOptions(FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST);
    dialog.SetTitle(title);
    dialog.SetOkButtonLabel("Choose folder");
    if (!string.IsNullOrEmpty(start)) {
      try { IShellItem folder; SHCreateItemFromParsingName(start, IntPtr.Zero, typeof(IShellItem).GUID, out folder); dialog.SetFolder(folder); } catch { }
    }
    // Delta runs in the background, and Windows does not let a background program put a window in front of the
    // browser. An invisible top-most owner window keeps the dialog above everything; the Alt tap is the usual way
    // to be allowed to take the foreground. A program started hidden hides the first window it shows, so the owner's
    // Show() is spent on that, and ShowWindow makes it really visible (it stays invisible: 1 px, opacity 0).
    using (var owner = new Form { TopMost = true, ShowInTaskbar = false, FormBorderStyle = FormBorderStyle.None, Opacity = 0,
                                  StartPosition = FormStartPosition.CenterScreen, Width = 1, Height = 1 }) {
      owner.Show();
      ShowWindow(owner.Handle, 5);
      keybd_event(0x12, 0, 0, UIntPtr.Zero);
      keybd_event(0x12, 0, 2, UIntPtr.Zero);
      SetForegroundWindow(owner.Handle);
      int hr = dialog.Show(owner.Handle);
      if (hr == CANCELLED) return "";
      if (hr != 0) Marshal.ThrowExceptionForHR(hr);
      IShellItem result; dialog.GetResult(out result);
      string chosen; result.GetDisplayName(SIGDN_FILESYSPATH, out chosen);
      return chosen;
    }
  }
}
'@
if ($env:DELTA_PICK_DRYRUN -eq '1') { 'OK'; return }
$start = $env:DELTA_PICK_START
if ($env:DELTA_PICK_WAIT -eq '1') {
  # Standing by: everything above is already loaded, so the window opens as soon as the start folder arrives.
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { return } # Delta stopped
  $start = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($line))
}
if ($env:DELTA_PICK_ECHO -eq '1') { 'START:' + $start; return }
$chosen = [DeltaFolderPicker]::Pick($start, 'Choose a project folder')
# Base64 of UTF-8: the console code page would mangle names like "Été" or Hindi/Telugu folder names.
if ($chosen) { 'PATH:' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($chosen)) } else { 'CANCELLED' }
`;

/** The powershell.exe arguments for the Windows dialog (-EncodedCommand avoids every quoting problem). */
export function windowsPickerArgs() {
  return ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-STA', '-EncodedCommand', Buffer.from(WIN_SCRIPT, 'utf16le').toString('base64')];
}

/** Read what the Windows script printed. */
export function parseWindowsPicker(stdout) {
  const out = String(stdout || '');
  const m = out.match(/PATH:([A-Za-z0-9+/=]+)/);
  if (m) return { path: Buffer.from(m[1], 'base64').toString('utf8') };
  if (/CANCELLED/.test(out)) return { cancelled: true };
  return { unsupported: true };
}

const windowsPowerShell = () => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

// Starting PowerShell and compiling the C# takes several seconds on a normal laptop. One picker is therefore kept ready
// in the background, and a new one is started after each use.
let standby = null;
function startPicker(spawnImpl) {
  const child = spawnImpl(windowsPowerShell(), windowsPickerArgs(), { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, DELTA_PICK_WAIT: '1' } });
  const picker = { child, out: '', dead: false };
  picker.done = new Promise((resolve) => {
    const end = () => { picker.dead = true; resolve(picker.out); };
    child.on('error', end);
    child.on('close', end);
  });
  child.stdout.on('data', (d) => { picker.out += d; });
  child.stdin.on('error', () => { /* it exited early; `done` reports that */ });
  return picker;
}

/** Windows: get a picker ready so the first click opens at once. */
export function prewarmPicker({ platform = process.platform, spawnImpl = spawn } = {}) {
  if (platform !== 'win32' || (standby && !standby.dead)) return;
  try { standby = startPicker(spawnImpl); } catch { standby = null; }
}

async function pickWindows(startDir, spawnImpl) {
  let picker;
  try { picker = standby && !standby.dead ? standby : startPicker(spawnImpl); } catch { return { unsupported: true }; }
  standby = null;
  const timer = setTimeout(() => picker.child.kill(), 5 * 60_000);
  picker.child.stdin.end(`${Buffer.from(startDir).toString('base64')}\n`);
  let result = parseWindowsPicker(await picker.done);
  clearTimeout(timer);
  // The one standing by said nothing (PowerShell kept the piped line, or it died): open one the direct way instead.
  if (result.unsupported) result = await pickOnce(startDir, spawnImpl);
  prewarmPicker({ platform: 'win32', spawnImpl });
  return result;
}

function pickOnce(startDir, spawnImpl) {
  return new Promise((resolve) => {
    let child;
    try { child = spawnImpl(windowsPowerShell(), windowsPickerArgs(), { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: 5 * 60_000, env: { ...process.env, DELTA_PICK_START: startDir } }); }
    catch { return resolve({ unsupported: true }); }
    let out = '';
    const end = () => resolve(parseWindowsPicker(out));
    child.stdout.on('data', (d) => { out += d; });
    child.on('error', end);
    child.on('close', end);
  });
}

/** Open the native folder dialog on this computer. */
export function pickFolder({ startDir = os.homedir(), platform = process.platform, spawnImpl = spawn } = {}) {
  return new Promise((resolve) => {
    if (platform === 'darwin') {
      const script = `tell application "System Events" to activate\nPOSIX path of (choose folder with prompt "Choose a project folder" default location (POSIX file "${startDir}"))`;
      execFile('osascript', ['-e', script], { timeout: 5 * 60_000 }, (err, stdout) => {
        if (err) return resolve(/-128|cancel/i.test(String(err.message)) ? { cancelled: true } : { unsupported: true });
        resolve({ path: stdout.trim().replace(/\/$/, '') });
      });
      return;
    }
    if (platform === 'win32') {
      resolve(pickWindows(startDir, spawnImpl));
      return;
    }
    resolve({ unsupported: true });
  });
}
