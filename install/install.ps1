# CodeArch installer for Windows (PowerShell 5.1 or newer).
# Checks Node.js, installs the "getcodearch" npm package globally, checks PATH,
# and suggests local models. Safe to run again. Asks before installing anything. No admin needed.
# Usage: .\install.ps1      (or: irm <URL>/install.ps1 | iex)

$ErrorActionPreference = 'Stop'
$Pkg = 'getcodearch'
$Need = 22

function Ask($q) { $a = Read-Host "$q [y/N]"; return ($a -match '^(y|yes)$') }
function NodeMajor {
  $n = Get-Command node -ErrorAction SilentlyContinue
  if (-not $n) { return $null }
  try { return [int]((& node -p 'process.versions.node.split(".")[0]')) } catch { return $null }
}
function RefreshPath {
  $env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')
}

Write-Host 'CodeArch installer'
Write-Host ''

$major = NodeMajor
if (-not $major -or $major -lt $Need) {
  if (-not $major) { Write-Host "Node.js was not found. CodeArch needs Node.js $Need or newer." }
  else { Write-Host "Node.js $major found. CodeArch needs Node.js $Need or newer." }
  if (Get-Command winget -ErrorAction SilentlyContinue) {
    if (Ask 'Install Node.js LTS with winget (winget install OpenJS.NodeJS.LTS)?') {
      winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements
      RefreshPath
    }
  } else {
    Write-Host 'winget is not available. Install Node.js from https://nodejs.org (or use nvm-windows), then run this script again.'
  }
  $major = NodeMajor
  if (-not $major -or $major -lt $Need) {
    Write-Host "Node.js $Need or newer is still missing. Open a new terminal after installing it and run this script again."
    exit 1
  }
}
Write-Host "Node.js $(node -v) is fine."

npm install -g $Pkg
if ($LASTEXITCODE -ne 0) { Write-Host 'npm install failed. See the message above.'; exit 1 }

# PATH check
if (-not (Get-Command codearch -ErrorAction SilentlyContinue)) {
  $bin = (npm config get prefix).Trim()
  Write-Host ''
  Write-Host "codearch was installed but its folder is not on your PATH: $bin"
  if (Ask 'Add it to your user PATH?') {
    $user = [Environment]::GetEnvironmentVariable('Path','User')
    if (($user -split ';') -notcontains $bin) {
      [Environment]::SetEnvironmentVariable('Path', ($user.TrimEnd(';') + ';' + $bin), 'User')
    }
    Write-Host 'Added. Open a new terminal, then run: codearch'
  } else {
    Write-Host "Add $bin to your PATH yourself."
  }
  $env:Path += ";$bin"
}
$cmd = Get-Command codearch -ErrorAction SilentlyContinue
if ($cmd) { Write-Host "Installed: $($cmd.Source)" }

Write-Host ''
if (Get-Command ollama -ErrorAction SilentlyContinue) {
  Write-Host 'Ollama found. For local explanations run:'
} else {
  Write-Host 'Optional: install Ollama (https://ollama.com) to explain code with a model on your machine, then run:'
  Write-Host '(Without it CodeArch still works and can use a cloud key from its settings.)'
}
Write-Host '  ollama pull qwen3:1.7b'
Write-Host '  ollama pull nomic-embed-text'
Write-Host ''
Write-Host 'Done. Try:  codearch .'
