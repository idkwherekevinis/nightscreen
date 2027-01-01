# Nightscreen one-command setup for Windows.
#
#   irm https://nightscreen.wherekevin.is/setup.ps1 | iex
#   powershell -ExecutionPolicy Bypass -File scripts\setup.ps1     (from a checkout)
#
# Installs what is missing (Git, Node.js, mpv) with winget, or Chocolatey if
# winget isn't available. Installs npm dependencies, builds Nightscreen, starts
# Stremio's streaming server with NO_CORS=1, starts Nightscreen on
# http://localhost:3847 and opens nightscreen.wherekevin.is to pair.
# Safe to run again: finished steps are skipped. Takes no options.
#
# $env:NIGHTSCREEN_DRY_RUN = "1" prints what it would do and changes nothing (for CI).

$ErrorActionPreference = "Stop"
$RepoUrl = "https://github.com/idkwherekevinis/nightscreen.git"
$CloneDir = if ($env:NIGHTSCREEN_DIR) { $env:NIGHTSCREEN_DIR } else { Join-Path $HOME "nightscreen" }
$Port = if ($env:NIGHTSCREEN_PORT) { $env:NIGHTSCREEN_PORT } else { "3847" }
$AppUrl = "http://localhost:$Port"
$SiteUrl = "https://nightscreen.wherekevin.is"
$StreamPort = 11470
$ServerUrl = "https://dl.strem.io/server/v4.25.3/desktop/server.js"
$DataHome = Join-Path $(if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { Join-Path $HOME ".local/share" }) "Nightscreen"
$Dry = $env:NIGHTSCREEN_DRY_RUN -eq "1"
$PairingToken = ""
$NeedRestart = $false

function Say($m) { Write-Host $m }
function Step($m) { Write-Host ""; Write-Host "==> $m" }
function Skip($m) { Write-Host "    ok: $m" }
function Plan($m) { Write-Host "    would: $m" }
function Die($m) { Write-Host ""; Write-Host "setup: $m"; exit 1 }
function Have($name) { [bool](Get-Command $name -ErrorAction SilentlyContinue) }

function Refresh-Path {
  $machine = [Environment]::GetEnvironmentVariable("Path", "Machine")
  $user = [Environment]::GetEnvironmentVariable("Path", "User")
  $env:Path = "$machine;$user"
}

function Test-Checkout($dir) {
  $pkg = Join-Path $dir "package.json"
  (Test-Path $pkg) -and ((Get-Content $pkg -Raw) -match '"name":\s*"nightscreen"')
}

function Find-Root {
  if ($PSScriptRoot) {
    $dir = Split-Path -Parent $PSScriptRoot
    if (Test-Checkout $dir) { return $dir }
  }
  if (Test-Checkout (Get-Location).Path) { return (Get-Location).Path }
  return $CloneDir
}

function Install-Package($wingetId, $chocoId, $label) {
  if (Have winget) {
    if ($Dry) { Plan "winget install --id $wingetId ($label)"; return }
    winget install --id $wingetId -e --accept-source-agreements --accept-package-agreements --silent | Out-Host
  } elseif (Have choco) {
    if ($Dry) { Plan "choco install $chocoId -y ($label)"; return }
    choco install $chocoId -y | Out-Host
  } elseif ($Dry) {
    Plan "install $label with winget, or Chocolatey if winget is missing"
    return
  } else {
    Die "Neither winget nor Chocolatey is available. Install $label yourself, then run this again."
  }
  Refresh-Path
}

function Test-Node {
  if (-not (Have node)) { return $false }
  try { $v = [version]((node -v).TrimStart("v")) } catch { return $false }
  return ($v.Major -gt 20) -or ($v.Major -eq 20 -and $v.Minor -ge 9)
}

function Scoop-Roots {
  $roots = @()
  if ($env:SCOOP) { $roots += $env:SCOOP }
  if ($HOME) { $roots += (Join-Path $HOME "scoop") }
  if ($env:SCOOP_GLOBAL) { $roots += $env:SCOOP_GLOBAL }
  if ($env:ProgramData) { $roots += (Join-Path $env:ProgramData "scoop") }
  return $roots | Where-Object { $_ } | Select-Object -Unique
}

function Find-Mpv {
  # A session opened before scoop (or another installer) updated User Path
  # still has the old $env:Path. Read Machine+User Path from the registry.
  Refresh-Path
  $onPath = Get-Command mpv -ErrorAction SilentlyContinue
  if ($onPath -and $onPath.Source) { return @{ Path = $onPath.Source; OnPath = $true } }
  if (Have mpv) { return @{ Path = "mpv"; OnPath = $true } }
  $candidates = @(
    "$env:ProgramFiles\mpv\mpv.exe",
    "$env:LOCALAPPDATA\Programs\mpv\mpv.exe",
    "$env:ProgramData\chocolatey\bin\mpv.exe"
  )
  foreach ($root in Scoop-Roots) {
    $candidates += (Join-Path $root "shims\mpv.exe")
    $candidates += (Join-Path $root "apps\mpv\current\mpv.exe")
    $candidates += (Join-Path $root "apps\mpv-git\current\mpv.exe")
    $apps = Join-Path $root "apps"
    if (Test-Path $apps) {
      Get-ChildItem -Path $apps -Directory -ErrorAction SilentlyContinue | ForEach-Object {
        $candidates += (Join-Path $_.FullName "current\mpv.exe")
      }
    }
  }
  foreach ($p in $candidates) {
    if ($p -and (Test-Path $p)) { return @{ Path = $p; OnPath = $false } }
  }
  return $null
}

function Test-Mpv { [bool](Find-Mpv) }

function Save-MpvOverride([string]$mpvPath) {
  $stored = [Environment]::GetEnvironmentVariable("NIGHTSCREEN_MPV", "User")
  if ($Dry) {
    if ($stored -ne $mpvPath) {
      Plan "set USER NIGHTSCREEN_MPV to $mpvPath"
      $script:NeedRestart = $true
    }
    return
  }
  $env:NIGHTSCREEN_MPV = $mpvPath
  if ($stored -eq $mpvPath) { return }
  [Environment]::SetEnvironmentVariable("NIGHTSCREEN_MPV", $mpvPath, "User")
  $script:NeedRestart = $true
  Say "    saved NIGHTSCREEN_MPV=$mpvPath"
}

function Remember-Mpv {
  $found = Find-Mpv
  if ($found -and -not $found.OnPath -and $found.Path -ne "mpv") { Save-MpvOverride $found.Path }
  return [bool]$found
}

function Ensure-Tools {
  Step "Checking tools"
  if (Have git) { Skip "Git" } else { Step "Installing Git"; Install-Package "Git.Git" "git" "Git" }
  if ((Test-Node) -and (Have npm.cmd)) { Skip "Node.js $(node -v)" }
  else {
    Step "Installing Node.js"
    Install-Package "OpenJS.NodeJS.LTS" "nodejs-lts" "Node.js"
    if (-not $Dry) { $script:NeedRestart = $true }
    if (-not $Dry -and -not (Test-Node)) { Die "Node.js 20.9 or newer is required." }
  }
  if (Remember-Mpv) { Skip "mpv" }
  else {
    Step "Installing mpv"
    Install-Package "mpv.mpv" "mpvio" "mpv"
    if (-not $Dry) { $script:NeedRestart = $true }
    if (-not $Dry) { [void](Remember-Mpv) }
  }
}

function Ensure-Checkout([string]$root) {
  if (Test-Checkout $root) { Skip "checkout at $root"; return }
  if ($Dry) { Plan "git clone $RepoUrl $root"; return }
  if (-not (Have git)) { Step "Installing Git"; Install-Package "Git.Git" "git" "Git" }
  if (Test-Path $root) { Die "$root exists but isn't a Nightscreen checkout. Move it away, or set NIGHTSCREEN_DIR to another folder." }
  Step "Downloading Nightscreen into $root"
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $root) | Out-Null
  git clone --quiet $RepoUrl $root
}

function Ensure-Dependencies($root) {
  Step "Installing Nightscreen's dependencies"
  $stamp = Join-Path $root "node_modules\.nightscreen-lock"
  $lock = Join-Path $root "package-lock.json"
  if ((Test-Path (Join-Path $root "node_modules\next")) -and (Test-Path $stamp) -and
      ((Get-FileHash $lock).Hash -eq (Get-FileHash $stamp).Hash)) {
    Skip "npm packages already installed"; return
  }
  if ($Dry) { Plan "npm ci (in $root)"; return }
  Push-Location $root
  try { & npm.cmd ci --no-audit --no-fund; if ($LASTEXITCODE -ne 0) { Die "npm ci failed." } } finally { Pop-Location }
  Copy-Item $lock $stamp -Force
}

function Ensure-Build($root) {
  Step "Building Nightscreen"
  $buildId = Join-Path $root ".next\BUILD_ID"
  if (Test-Path $buildId) {
    $built = (Get-Item $buildId).LastWriteTimeUtc
    $newer = Get-ChildItem -Path (Join-Path $root "src") -Recurse -File | Where-Object { $_.LastWriteTimeUtc -gt $built } | Select-Object -First 1
    foreach ($f in @("package.json", "package-lock.json", "next.config.ts")) {
      $p = Join-Path $root $f
      if ((Test-Path $p) -and (Get-Item $p).LastWriteTimeUtc -gt $built) { $newer = $p }
    }
    if (-not $newer) { Skip "build is up to date"; return }
  }
  if ($Dry) { Plan "npm run build (in $root)"; return }
  Push-Location $root
  try { & npm.cmd run build | Out-Null; if ($LASTEXITCODE -ne 0) { Die "npm run build failed." } } finally { Pop-Location }
}

function Ensure-PairingToken($root) {
  $file = Join-Path $root "data\.setup-token"
  Step "Pairing token"
  if ((Test-Path $file) -and (Get-Item -Force $file).Length -gt 0) { Skip "already created (kept in data\.setup-token)"; return }
  if ($Dry) { Plan "create data\.setup-token and print it once"; return }
  New-Item -ItemType Directory -Force -Path (Join-Path $root "data") | Out-Null
  $bytes = New-Object byte[] 24
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $script:PairingToken = -join ($bytes | ForEach-Object { $_.ToString("x2") })
  Set-Content -Path $file -Value $script:PairingToken -NoNewline -Encoding ascii
}

function Test-Stream { try { $null = Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 "http://127.0.0.1:$StreamPort/stats.json"; return $true } catch { return $false } }

function Test-StreamCors {
  try {
    $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 -Headers @{ Origin = "https://nightscreen.wherekevin.is" } "http://127.0.0.1:$StreamPort/stats.json"
    return [bool]$r.Headers["Access-Control-Allow-Origin"]
  } catch { return $false }
}

function Test-Docker {
  if (-not (Have docker)) { return $false }
  try { docker info *> $null; return $LASTEXITCODE -eq 0 } catch { return $false }
}

function Stop-StreamListener {
  if ((Test-Docker) -and ((docker ps --format "{{.Names}}") -contains "nightscreen-stremio")) {
    docker stop nightscreen-stremio *> $null
  }
  $conns = Get-NetTCPConnection -LocalPort $StreamPort -State Listen -ErrorAction SilentlyContinue
  foreach ($c in $conns) {
    $p = Get-CimInstance Win32_Process -Filter "ProcessId = $($c.OwningProcess)" -ErrorAction SilentlyContinue
    if ($p -and ("$($p.Name) $($p.CommandLine)" -match "stremio|server\.js")) {
      Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
    }
  }
}

function Start-StreamServer {
  if (Test-Docker) {
    Say "    starting it with Docker"
    $names = docker ps -a --format "{{.Names}}"
    if ($names -contains "nightscreen-stremio") {
      if ($Dry) { Plan "docker start nightscreen-stremio" } else { docker start nightscreen-stremio | Out-Null }
    } else {
      if ($Dry) { Plan "docker run -d --name nightscreen-stremio -e NO_CORS=1 -p 127.0.0.1:11470:11470 stremio/server:latest" }
      else { docker run -d --name nightscreen-stremio --restart unless-stopped -e NO_CORS=1 -p "127.0.0.1:11470:11470" stremio/server:latest | Out-Null }
    }
    return
  }
  Say "    starting the standalone server"
  $dir = Join-Path $DataHome "stremio-server"
  $js = Join-Path $dir "server.js"
  if (-not (Test-Path $js)) {
    Say "    downloading Stremio's streaming server"
    if ($Dry) { Plan "download $ServerUrl" } else { New-Item -ItemType Directory -Force -Path $dir | Out-Null; Invoke-WebRequest -UseBasicParsing $ServerUrl -OutFile $js }
  }
  if ($Dry) { Plan "NO_CORS=1 node server.js (in the background)"; return }
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $log = Join-Path $dir "server.log"
  $cmd = '$env:NO_CORS=''1''; $env:APP_PATH=''' + "$dir\data" + '''; Set-Location ''' + $dir + '''; node ''' + $js + ''' *> ''' + $log + ''''
  Start-Process -FilePath "powershell.exe" -ArgumentList "-NoProfile", "-WindowStyle", "Hidden", "-Command", $cmd -WindowStyle Hidden | Out-Null
}

function Wait-Stream {
  for ($i = 0; $i -lt 60; $i++) { if (Test-Stream) { return $true }; Start-Sleep -Milliseconds 500 }
  return $false
}

function Ensure-StreamServer {
  Step "Stremio streaming server (port $StreamPort)"
  if (Test-Stream) {
    if (Test-StreamCors) { Skip "running with NO_CORS"; return }
    Say "    running without NO_CORS; restarting it with NO_CORS=1"
    if ($Dry) { Plan "stop the streaming server on port $StreamPort" }
    else {
      Stop-StreamListener
      for ($i = 0; $i -lt 20 -and (Test-Stream); $i++) { Start-Sleep -Milliseconds 250 }
      if (Test-Stream) { Say "    note: couldn't stop it. Quit Stremio and run this again."; return }
    }
  }
  Start-StreamServer
  if ($Dry) { return }
  if (-not (Wait-Stream)) { Die "The streaming server didn't start." }
  Skip "running with NO_CORS=1"
}

function Test-App { try { $null = Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 "http://127.0.0.1:$Port/api/health"; return $true } catch { return $false } }

function Stop-App {
  $conns = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
  foreach ($c in $conns) {
    Stop-Process -Id $c.OwningProcess -Force -ErrorAction SilentlyContinue
  }
  for ($i = 0; $i -lt 20 -and (Test-App); $i++) { Start-Sleep -Milliseconds 250 }
}

function Start-App($root) {
  Step "Starting Nightscreen"
  if (Test-App) {
    if (-not $NeedRestart) { Skip "already running at $AppUrl"; return }
    Say "    environment changed; restarting so Nightscreen picks it up"
    if ($Dry) { Plan "stop Nightscreen on port $Port and start it again"; return }
    Stop-App
    if (Test-App) { Die "Nightscreen is still running on port $Port and could not be restarted." }
  }
  if ($Dry) { Plan "npm run start (in the background, port $Port)"; return }
  Refresh-Path
  $logDir = Join-Path $DataHome "logs"
  New-Item -ItemType Directory -Force -Path $logDir | Out-Null
  $prefix = '$env:PORT=''' + $Port + '''; '
  if ($env:NIGHTSCREEN_MPV) { $prefix += '$env:NIGHTSCREEN_MPV=''' + $env:NIGHTSCREEN_MPV + '''; ' }
  $cmd = $prefix + 'Set-Location ''' + $root + '''; & npm.cmd run start *> ''' + "$logDir\server.log" + ''''
  Start-Process -FilePath "powershell.exe" -ArgumentList "-NoProfile", "-WindowStyle", "Hidden", "-Command", $cmd -WindowStyle Hidden | Out-Null
  for ($i = 0; $i -lt 120; $i++) { if (Test-App) { Skip "running at $AppUrl"; return }; Start-Sleep -Milliseconds 500 }
  Die "Nightscreen didn't start. See $logDir\server.log"
}

if ($args.Count -gt 0) { Die "This script takes no options. Set NIGHTSCREEN_DRY_RUN=1 to preview it." }
if ($Dry) { Say "(dry run: nothing will be changed)" }
$Root = Find-Root
Ensure-Checkout $Root
Ensure-Tools
if ($Dry -and -not (Test-Checkout $Root)) {
  Plan "npm ci, npm run build and the pairing token, inside $Root"
} else {
  Ensure-Dependencies $Root
  $example = Join-Path $Root ".env.example"
  $local = Join-Path $Root ".env.local"
  if ((Test-Path $example) -and -not (Test-Path $local)) { if ($Dry) { Plan "copy .env.example to .env.local" } else { Copy-Item $example $local } }
  Ensure-Build $Root
  Ensure-PairingToken $Root
}
Ensure-StreamServer
Start-App $Root
Step "Done"
Say "Nightscreen is running at $AppUrl"
Say "Open $SiteUrl when you want it. Nothing opens by itself."
if ($PairingToken) {
  Say "Pairing token (shown only this once; paste it into the website if it asks):"
  Say "  $PairingToken"
}
# Test-Docker's "docker info" leaves a nonzero code when Docker isn't running, and CI reports it as
# a failure. Don't use "exit 0" here: under "irm | iex" it closes the user's PowerShell window.
$global:LASTEXITCODE = 0
