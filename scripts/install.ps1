# Delta installer for Windows. No git needed. Works in Windows PowerShell 5.1 and PowerShell 7.
#
# Open PowerShell (Start menu > type "PowerShell") and paste:
#   irm https://raw.githubusercontent.com/ds1734770-dot/agentic-dashboard/main/scripts/install.ps1 | iex
# From the old Command Prompt (cmd.exe) instead:
#   powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://raw.githubusercontent.com/ds1734770-dot/agentic-dashboard/main/scripts/install.ps1 | iex"
#
# Run it again to update. Uninstall (keeps your data in %USERPROFILE%\.delta):
#   & ([scriptblock]::Create((irm https://raw.githubusercontent.com/ds1734770-dot/agentic-dashboard/main/scripts/install.ps1))) -Uninstall
#
# What it does: checks Node.js 20.12+ (offers to install it with winget), downloads Delta into %LOCALAPPDATA%\Delta\app,
# installs its packages, and adds a "Delta" icon to the Desktop and the Start menu. Opening the icon starts Delta in the
# background (no window) and opens http://localhost:3000. Your data stays in %USERPROFILE%\.delta.
#
# Settings for testing (all optional, as environment variables):
#   DELTA_INSTALL_DIR   folder for the app, launcher and icon (default %LOCALAPPDATA%\Delta)
#   DELTA_SOURCE_ZIP    a local .zip shaped like GitHub's, instead of downloading
#   DELTA_NO_SHORTCUTS  1 = no icons, no start-at-sign-in
#   DELTA_NO_START      1 = don't start Delta at the end
#   DELTA_YES           1 = no questions: take every default
#   DELTA_UNINSTALL     1 = same as -Uninstall
#
#   DELTA_UPDATE        1 = used by Delta's Update button: keep the shortcuts as they are, open no new browser tab
#
# Keep this file plain ASCII: Windows PowerShell 5.1 reads a file without a BOM as ANSI.

function Invoke-DeltaInstall {
  param([switch]$Uninstall)

  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue' # the progress bar makes downloads and unzipping many times slower in 5.1
  try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch { }

  $repo = 'ds1734770-dot/agentic-dashboard'
  $branch = 'main'
  $root = if ($env:DELTA_INSTALL_DIR) { $env:DELTA_INSTALL_DIR.TrimEnd('\') } else { Join-Path $env:LOCALAPPDATA 'Delta' }
  $appDir = Join-Path $root 'app'
  $dataHome = if ($env:DELTA_HOME) { $env:DELTA_HOME } else { Join-Path $env:USERPROFILE '.delta' }
  $launcher = Join-Path $root 'launch.ps1'
  $cliCmd = Join-Path $root 'delta.cmd'
  $icoPath = Join-Path $root 'delta.ico'
  $psExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $desktopLnk = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Delta.lnk' # GetFolderPath follows OneDrive's Desktop
  $programs = [Environment]::GetFolderPath('Programs')
  $menuLnk = Join-Path $programs 'Delta.lnk'
  $stopLnk = Join-Path $programs 'Stop Delta.lnk'
  $startupLnk = Join-Path ([Environment]::GetFolderPath('Startup')) 'Delta.lnk'
  $port = if ($env:PORT) { $env:PORT } else { '3000' }
  $yes = ($env:DELTA_YES -eq '1')
  $update = ($env:DELTA_UPDATE -eq '1')

  function Say([string]$m) { Write-Host $m }
  function Step([string]$m) { Write-Host ''; Write-Host "==> $m" -ForegroundColor Cyan }
  function Ask([string]$q, [bool]$def) {
    if ($yes) { return $def }
    $hint = if ($def) { '[Y/n]' } else { '[y/N]' }
    $a = Read-Host "$q $hint"
    if ($a -match '^\s*[Yy]') { return $true }
    if ($a -match '^\s*[Nn]') { return $false }
    return $def
  }
  # A native program, with its output on screen. EAP stays 'Continue' around it: in Windows PowerShell 5.1 (and the ISE)
  # a program writing warnings to stderr would otherwise count as a failure. Returns the exit code.
  function Run([string]$exe, [string[]]$argList) {
    $old = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try { & $exe @argList | Out-Host; return $LASTEXITCODE } finally { $ErrorActionPreference = $old }
  }
  function Q([string]$s) { "'" + ($s -replace "'", "''") + "'" } # a PowerShell single-quoted string
  function Find-Node {
    $c = Get-Command node.exe -ErrorAction SilentlyContinue
    if ($c) { return $c.Source }
    foreach ($p in @((Join-Path $env:ProgramFiles 'nodejs\node.exe'), (Join-Path $env:LOCALAPPDATA 'Programs\nodejs\node.exe'))) {
      if (Test-Path -LiteralPath $p) { return $p }
    }
    return $null
  }
  function Get-NodeVersion([string]$exe) {
    if (-not $exe) { return $null }
    $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    try { $v = & $exe -p 'process.versions.node'; if ($LASTEXITCODE -eq 0 -and $v) { return ([string]$v).Trim() } } catch { } finally { $ErrorActionPreference = $old }
    return $null
  }
  function Test-NodeOk([string]$v) {
    if (-not $v) { return $false }
    $p = $v.Split('.')
    $maj = [int]$p[0]; $min = [int]$p[1]
    return (($maj -gt 20) -or (($maj -eq 20) -and ($min -ge 12)))
  }
  function Refresh-Path {
    $m = [Environment]::GetEnvironmentVariable('Path', 'Machine')
    $u = [Environment]::GetEnvironmentVariable('Path', 'User')
    $env:Path = "$m;$u"
  }
  function Stop-Delta([string]$nodeExe) {
    if ($nodeExe -and (Test-Path -LiteralPath (Join-Path $appDir 'bin\delta.js'))) {
      $null = Run $nodeExe @((Join-Path $appDir 'bin\delta.js'), 'stop')
    }
  }
  function Remove-Ours {
    foreach ($l in @($desktopLnk, $menuLnk, $stopLnk, $startupLnk)) {
      if (Test-Path -LiteralPath $l) { Remove-Item -LiteralPath $l -Force; Say "Removed $l" }
    }
  }
  # Never delete a folder this installer did not make.
  function Assert-SafeRoot {
    $full = [IO.Path]::GetFullPath($root).TrimEnd('\')
    $bad = @($env:USERPROFILE, $env:LOCALAPPDATA, $env:APPDATA, $env:SystemRoot, $env:ProgramFiles, [IO.Path]::GetFullPath($dataHome)) | ForEach-Object { if ($_) { $_.TrimEnd('\') } }
    if (($full.Length -le 3) -or ($bad -contains $full)) { throw "Refusing to install into $full. Set DELTA_INSTALL_DIR to a new folder." }
    if ((Test-Path -LiteralPath $appDir) -and -not (Test-Path -LiteralPath (Join-Path $appDir '.delta-app'))) {
      if (@(Get-ChildItem -LiteralPath $appDir -Force).Count -gt 0) { throw "$appDir exists and was not made by this installer. Move it away or set DELTA_INSTALL_DIR to another folder." }
    }
  }

  # ------------------------------------------------------------------ uninstall
  if ($Uninstall) {
    Step "Uninstalling Delta (your data in $dataHome stays)"
    Stop-Delta (Find-Node)
    Remove-Ours
    if (Test-Path -LiteralPath (Join-Path $appDir '.delta-app')) { Remove-Item -LiteralPath $appDir -Recurse -Force; Say "Removed $appDir" }
    foreach ($f in @($launcher, $cliCmd, $icoPath)) { if (Test-Path -LiteralPath $f) { Remove-Item -LiteralPath $f -Force } }
    if ((Test-Path -LiteralPath $root) -and (@(Get-ChildItem -LiteralPath $root -Force).Count -eq 0)) { Remove-Item -LiteralPath $root -Force }
    Say ''
    Say "Delta is uninstalled. Your threads, settings and login are still in $dataHome (delete that folder to remove them too)."
    return
  }

  # ------------------------------------------------------------------ Node.js
  Step 'Checking Node.js'
  $node = Find-Node
  $ver = Get-NodeVersion $node
  if (-not (Test-NodeOk $ver)) {
    if ($ver) { Say "Delta needs Node.js 20.12 or newer; you have $ver." } else { Say 'Delta needs Node.js 20.12 or newer, and it is not installed.' }
    $winget = Get-Command winget.exe -ErrorAction SilentlyContinue
    if (-not $winget) {
      Say ''
      Say 'Install Node.js from https://nodejs.org (the LTS button, then run the downloaded .msi),'
      Say 'then close this window, open a new PowerShell and paste the install line again.'
      throw 'Node.js is required.'
    }
    if (-not (Ask 'Install Node.js LTS now with winget?' $true)) { throw 'Node.js is required. Get it at https://nodejs.org, then run this again.' }
    $code = Run $winget.Source @('install', '-e', '--id', 'OpenJS.NodeJS.LTS', '--accept-source-agreements', '--accept-package-agreements')
    Refresh-Path
    $node = Find-Node
    $ver = Get-NodeVersion $node
    if (-not (Test-NodeOk $ver)) {
      throw "Node.js was not installed (winget exit code $code). Install it from https://nodejs.org, then open a new PowerShell and run this again."
    }
  }
  $nodeDir = Split-Path -Parent $node
  $npm = Join-Path $nodeDir 'npm.cmd'
  if (-not (Test-Path -LiteralPath $npm)) { $c = Get-Command npm.cmd -ErrorAction SilentlyContinue; if ($c) { $npm = $c.Source } else { throw "npm was not found next to $node. Reinstall Node.js from https://nodejs.org" } }
  $env:Path = "$nodeDir;$env:Path" # npm runs `node` by name
  Say "Node.js $ver at $node"

  # ------------------------------------------------------------------ download
  Assert-SafeRoot
  New-Item -ItemType Directory -Force -Path $root | Out-Null
  $tmp = Join-Path $env:TEMP ('delta-install-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Force -Path $tmp | Out-Null
  $staging = Join-Path $root '.staging' # unzip next to the app, so the final move stays on one drive
  $newDir = Join-Path $root 'app.new'
  try {
    Step 'Downloading Delta'
    $zip = Join-Path $tmp 'delta.zip'
    if ($env:DELTA_SOURCE_ZIP) {
      Copy-Item -LiteralPath $env:DELTA_SOURCE_ZIP -Destination $zip
    } else {
      try { Invoke-WebRequest -UseBasicParsing -Uri "https://codeload.github.com/$repo/zip/refs/heads/$branch" -OutFile $zip }
      catch { throw "Could not download Delta from GitHub ($($_.Exception.Message)). Check your internet connection and try again." }
    }
    foreach ($d in @($staging, $newDir)) { if (Test-Path -LiteralPath $d) { Remove-Item -LiteralPath $d -Recurse -Force } }
    Expand-Archive -LiteralPath $zip -DestinationPath $staging -Force
    $src = Get-ChildItem -LiteralPath $staging -Directory | Select-Object -First 1
    if (-not $src -or -not (Test-Path -LiteralPath (Join-Path $src.FullName 'bin\delta.js'))) { throw 'The download does not look like Delta (no bin\delta.js).' }
    Move-Item -LiteralPath $src.FullName -Destination $newDir
    Set-Content -LiteralPath (Join-Path $newDir '.delta-app') -Value 'made by scripts/install.ps1' -Encoding Ascii

    # Packages go into the new folder first, so a failed install leaves the older copy working.
    Step "Installing Delta's packages (a minute or two)"
    $ptyOk = $true
    Push-Location -LiteralPath $newDir
    try {
      $code = Run $npm @('ci', '--omit=dev', '--no-audit', '--no-fund')
      if ($code -ne 0) { Say 'npm ci failed; trying npm install'; $code = Run $npm @('install', '--omit=dev', '--no-audit', '--no-fund') }
      if ($code -ne 0) {
        # Nearly always node-pty (the terminals) failing to build. Everything else works without it.
        $ptyOk = $false
        $code = Run $npm @('install', '--omit=dev', '--no-audit', '--no-fund', '--ignore-scripts')
        if ($code -ne 0) { throw "npm could not install Delta's packages (see the messages above)." }
      }
      if ((Run $node @('-e', 'require(''node-pty'')')) -ne 0) { $ptyOk = $false }
    } finally { Pop-Location }

    # Swap it in. A running Delta holds its files open, so it is stopped first (and started again below). The old copy
    # is renamed, not deleted, so a file that is still in use leaves it whole and it can be started again.
    Stop-Delta $node
    $oldDir = Join-Path $root 'app.old'
    if (Test-Path -LiteralPath $oldDir) { Remove-Item -LiteralPath $oldDir -Recurse -Force -ErrorAction SilentlyContinue }
    if (Test-Path -LiteralPath $appDir) {
      $moved = $false
      for ($i = 0; ($i -lt 10) -and -not $moved; $i++) {
        try { [IO.Directory]::Move($appDir, $oldDir); $moved = $true } catch { Start-Sleep -Seconds 1 } # Windows frees files a moment late
      }
      if (-not $moved) {
        if (Test-Path -LiteralPath $launcher) { Start-Process -FilePath $psExe -WindowStyle Hidden -ArgumentList ('-NoProfile -ExecutionPolicy Bypass -File "' + $launcher + '" -NoOpen') }
        throw "Could not replace $appDir (a file in it is in use). Close Delta and any window or terminal open in that folder, then run this again."
      }
    }
    try { Move-Item -LiteralPath $newDir -Destination $appDir }
    catch { if (Test-Path -LiteralPath $oldDir) { [IO.Directory]::Move($oldDir, $appDir) }; throw }
    if (Test-Path -LiteralPath $oldDir) { Remove-Item -LiteralPath $oldDir -Recurse -Force -ErrorAction SilentlyContinue }
  } finally {
    foreach ($d in @($tmp, $staging, $newDir)) { if (Test-Path -LiteralPath $d) { Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue } }
  }
  New-Item -ItemType Directory -Force -Path (Join-Path $dataHome 'logs') | Out-Null
  Say "Installed in $appDir"

  # ------------------------------------------------------------------ launcher
  # An update leaves the launcher and `delta` command as they are: they hold the port and data folder you chose.
  if (-not ($update -and (Test-Path -LiteralPath $launcher) -and (Test-Path -LiteralPath $cliCmd))) {
  # The icon runs this with a hidden PowerShell. It starts `node delta.js launch` with Start-Process -WindowStyle Hidden,
  # so Delta gets a console of its own that nobody sees (and that closing some other window can't take down), and the
  # programs Delta runs (git, agents) inherit it instead of flashing windows. No VBScript involved.
  $envLines = ''
  if ($env:DELTA_HOME) { $envLines += '$env:DELTA_HOME = ' + (Q $env:DELTA_HOME) + "`r`n" }
  if ($env:PORT) { $envLines += '$env:PORT = ' + (Q $env:PORT) + "`r`n" }
  $launchText = @"
# Opens Delta: starts it in the background if it is not running, then opens it in the browser. Made by install.ps1.
#   launch.ps1           start (if needed) and open the browser
#   launch.ps1 -NoOpen   start only (used at sign-in)
#   launch.ps1 -Stop     stop Delta
param([switch]`$NoOpen, [switch]`$Stop)
`$node = $(Q $node)
`$deltaJs = $(Q (Join-Path $appDir 'bin\delta.js'))
`$log = $(Q (Join-Path $dataHome 'logs\delta.log'))
$envLines
function Show-Box([string]`$text) {
  try { Add-Type -AssemblyName System.Windows.Forms; [void][System.Windows.Forms.MessageBox]::Show(`$text, 'Delta') } catch { }
}
if (-not (Test-Path -LiteralPath `$node)) {
  `$c = Get-Command node.exe -ErrorAction SilentlyContinue
  if (`$c) { `$node = `$c.Source } else { Show-Box 'Node.js was not found. Install it from https://nodejs.org, then open Delta again.'; exit 1 }
}
`$argLine = '"' + `$deltaJs + '" ' + `$(if (`$Stop) { 'stop' } else { 'launch' })
if (`$NoOpen) { `$argLine += ' --no-open' }
`$p = Start-Process -FilePath `$node -ArgumentList `$argLine -WindowStyle Hidden -PassThru
`$null = `$p.Handle # keeps the exit code readable
`$p.WaitForExit()   # not Start-Process -Wait: in Windows PowerShell that also waits for Delta itself, forever
if (`$Stop) { Show-Box 'Delta is stopped.'; exit 0 }
if (`$p.ExitCode -ne 0) {
  `$tail = ''
  try { `$tail = (Get-Content -LiteralPath `$log -Tail 12) -join "``r``n" } catch { }
  Show-Box ("Delta could not start.``r``n``r``n" + `$tail + "``r``n``r``nLog: " + `$log)
  exit 1
}
"@
  # UTF-8 with a BOM: the only way Windows PowerShell 5.1 reads a non-ASCII user name in these paths correctly.
  [IO.File]::WriteAllText($launcher, $launchText, (New-Object Text.UTF8Encoding $true))
  # `delta` for the command line (delta.cmd stop, doctor ...). cmd.exe reads .cmd files in the console's OEM code page.
  $cmdText = "@echo off`r`n"
  if ($env:DELTA_HOME) { $cmdText += "set ""DELTA_HOME=$($env:DELTA_HOME)""`r`n" }
  if ($env:PORT) { $cmdText += "set ""PORT=$($env:PORT)""`r`n" }
  $cmdText += """$node"" ""$(Join-Path $appDir 'bin\delta.js')"" %*`r`n"
  try { $oem = [Text.Encoding]::GetEncoding([Globalization.CultureInfo]::CurrentCulture.TextInfo.OEMCodePage) } catch { $oem = [Text.Encoding]::ASCII }
  [IO.File]::WriteAllText($cliCmd, $cmdText, $oem)
  }

  # ------------------------------------------------------------------ icons
  if (($env:DELTA_NO_SHORTCUTS -ne '1') -and -not $update) { # an update keeps your icons and the start-at-sign-in choice
    Step 'Adding Delta to the Desktop and the Start menu'
    # An .ico for the shortcut: Delta's own 192 px PNG inside an ICO wrapper (Windows Vista and later read PNG icons).
    $hasIcon = $false
    try {
      $png = [IO.File]::ReadAllBytes((Join-Path $appDir 'public\assets\icons\icon-192.png'))
      $ms = New-Object IO.MemoryStream
      $w = New-Object IO.BinaryWriter($ms)
      $w.Write([UInt16]0); $w.Write([UInt16]1); $w.Write([UInt16]1)                # ICONDIR: reserved, type 1 = icon, 1 image
      $w.Write([Byte]192); $w.Write([Byte]192); $w.Write([Byte]0); $w.Write([Byte]0) # width, height, palette, reserved
      $w.Write([UInt16]1); $w.Write([UInt16]32); $w.Write([UInt32]$png.Length); $w.Write([UInt32]22) # planes, bpp, size, offset
      $w.Write($png); $w.Flush()
      [IO.File]::WriteAllBytes($icoPath, $ms.ToArray())
      $hasIcon = $true
    } catch { Say 'No icon image found; the shortcut uses the default icon.' }

    try {
      $shell = New-Object -ComObject WScript.Shell
      $makeLnk = {
        param([string]$path, [string]$extraArgs, [string]$description)
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $path) | Out-Null
        $s = $shell.CreateShortcut($path)
        $s.TargetPath = $psExe
        $s.Arguments = ('-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $launcher + '"' + $extraArgs)
        $s.WorkingDirectory = $env:USERPROFILE
        $s.WindowStyle = 7 # minimized, so nothing pops up while PowerShell hides itself
        $s.Description = $description
        if ($hasIcon) { $s.IconLocation = "$icoPath,0" }
        $s.Save()
      }
      & $makeLnk $desktopLnk '' 'Open Delta'
      & $makeLnk $menuLnk '' 'Open Delta'
      & $makeLnk $stopLnk ' -Stop' 'Stop Delta'
      Say "Shortcuts: $desktopLnk and Start menu > Delta (plus Start menu > Stop Delta)"
      if (Ask 'Start Delta automatically when you sign in to Windows?' $false) {
        & $makeLnk $startupLnk ' -NoOpen' 'Start Delta at sign-in'
        Say "Delta will start when you sign in ($startupLnk)"
      } elseif (Test-Path -LiteralPath $startupLnk) {
        Remove-Item -LiteralPath $startupLnk -Force
      }
    } catch {
      Say "Could not create the shortcuts ($($_.Exception.Message))."
      Say "Start Delta by running: powershell -ExecutionPolicy Bypass -File `"$launcher`""
    }
  }

  # ------------------------------------------------------------------ start
  if ($env:DELTA_NO_START -ne '1') {
    Step 'Starting Delta'
    # Same as the icon: a hidden console of its own, so closing this window does not stop Delta.
    $launchArgs = '"' + (Join-Path $appDir 'bin\delta.js') + '" launch'
    if ($update) {
      $launchArgs += ' --no-open' # the page that asked for the update reloads itself
      Remove-Item Env:DELTA_UPDATE, Env:DELTA_YES, Env:DELTA_INSTALL_DIR, Env:DELTA_UPDATE_RESULT -ErrorAction SilentlyContinue # not for Delta or its agents
    }
    $p = Start-Process -FilePath $node -ArgumentList $launchArgs -WindowStyle Hidden -PassThru
    $null = $p.Handle
    $p.WaitForExit()
    if ($p.ExitCode -eq 0) { Say "Delta is running and should be open in your browser: http://localhost:$port" }
    else { Say "Delta did not start. See $(Join-Path $dataHome 'logs\delta.log')" }
  }

  Say ''
  Say "Done. Delta: http://localhost:$port  (the first time, you create your account there)"
  if (-not $ptyOk) { Say 'Note: terminals could not be set up (node-pty). Everything else works. To fix: install "Visual Studio Build Tools" (C++ workload), then run this line again.' }
  Say ''
  Say "  Open:     the Delta icon on your Desktop or in the Start menu"
  Say "  Stop:     Start menu > Stop Delta   (or: `"$cliCmd`" stop)"
  Say "  App:      $appDir"
  Say "  Data:     $dataHome  (threads, settings, login; kept on update and uninstall)"
  Say "  Log:      $(Join-Path $dataHome 'logs\delta.log')"
  Say '  Update:   paste the same install line again'
  Say "  Remove:   & ([scriptblock]::Create((irm https://raw.githubusercontent.com/$repo/$branch/scripts/install.ps1))) -Uninstall"
}

# `-Uninstall` reaches this script as a parameter when run as a file or scriptblock, and DELTA_UNINSTALL=1 works under iex.
$deltaUninstall = ($env:DELTA_UNINSTALL -eq '1') -or ($args -contains '-Uninstall')
$deltaResultFile = $env:DELTA_UPDATE_RESULT
try {
  Invoke-DeltaInstall -Uninstall:$deltaUninstall
  if ($deltaResultFile) { Set-Content -LiteralPath $deltaResultFile -Value 'ok' -Encoding Ascii }
} catch {
  if ($deltaResultFile) { Set-Content -LiteralPath $deltaResultFile -Value ('error: ' + $_.Exception.Message) -Encoding UTF8 }
  # No `exit` anywhere: under `irm | iex` it would close the PowerShell window before the message could be read.
  Write-Host ''
  Write-Host "Error: $($_.Exception.Message)" -ForegroundColor Red
}
