# CodeArch installer for Windows. No admin rights, no installer window, nothing outside your user folder.
#   irm <url>/install.ps1 | iex
#   .\install.ps1 -Zip .\dist\codearch-win-x64.zip      (install from a local build)
# Options: -InstallDir <path>  -NoPath  -NoShortcut  -NoFolderMenu
param(
  [string]$Zip = '',
  [string]$Url = 'https://github.com/OWNER/codearch/releases/latest/download/codearch-win-x64.zip',
  [string]$InstallDir = "$env:LOCALAPPDATA\Programs\CodeArch",
  [switch]$NoPath,
  [switch]$NoShortcut,
  [switch]$NoFolderMenu
)
$ErrorActionPreference = 'Stop'
$tmp = Join-Path ([IO.Path]::GetTempPath()) ("codearch-" + [guid]::NewGuid())
New-Item -ItemType Directory -Force $tmp | Out-Null
try {
  if (-not $Zip) {
    $Zip = Join-Path $tmp 'codearch.zip'
    Write-Host "Downloading CodeArch..."
    Invoke-WebRequest -Uri $Url -OutFile $Zip -UseBasicParsing
  }
  Write-Host "Unpacking..."
  Expand-Archive -Path $Zip -DestinationPath $tmp -Force
  $src = Get-ChildItem $tmp -Directory | Where-Object { Test-Path (Join-Path $_.FullName 'codearch.cmd') } | Select-Object -First 1
  if (-not $src) { throw 'The archive does not contain codearch.cmd' }
  # Replace the app folder but keep anything else the user put there.
  New-Item -ItemType Directory -Force $InstallDir | Out-Null
  foreach ($item in 'app', 'node.exe', 'codearch.cmd', 'VERSION') { Remove-Item (Join-Path $InstallDir $item) -Recurse -Force -ErrorAction SilentlyContinue }
  Copy-Item (Join-Path $src.FullName '*') $InstallDir -Recurse -Force
  $cmd = Join-Path $InstallDir 'codearch.cmd'

  if (-not $NoPath) {
    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    if (($userPath -split ';') -notcontains $InstallDir) {
      [Environment]::SetEnvironmentVariable('Path', ($userPath.TrimEnd(';') + ';' + $InstallDir).TrimStart(';'), 'User')
      Write-Host "Added to PATH. Open a new terminal to use: codearch"
    }
  }
  if (-not $NoShortcut) {
    $lnk = Join-Path ([Environment]::GetFolderPath('Programs')) 'CodeArch.lnk'
    $sh = New-Object -ComObject WScript.Shell
    $s = $sh.CreateShortcut($lnk); $s.TargetPath = $cmd; $s.WorkingDirectory = $env:USERPROFILE; $s.WindowStyle = 7; $s.Description = 'See how any codebase fits together'; $s.Save()
  }
  if (-not $NoFolderMenu) {
    # Right click a folder (or inside one): Open with CodeArch.
    foreach ($key in 'HKCU:\Software\Classes\Directory\shell\CodeArch', 'HKCU:\Software\Classes\Directory\Background\shell\CodeArch') {
      New-Item -Force $key | Out-Null
      Set-ItemProperty $key -Name '(default)' -Value 'Open with CodeArch'
      Set-ItemProperty $key -Name 'Icon' -Value (Join-Path $InstallDir 'node.exe')
      New-Item -Force "$key\command" | Out-Null
      $arg = if ($key -like '*Background*') { '%V' } else { '%1' }
      Set-ItemProperty "$key\command" -Name '(default)' -Value "`"$cmd`" `"$arg`""
    }
  }
  $ver = (Get-Content (Join-Path $InstallDir 'VERSION') -ErrorAction SilentlyContinue)
  Write-Host "CodeArch $ver installed in $InstallDir"
  Write-Host "Run: codearch            (home screen)"
  Write-Host "     codearch <folder>   (open a repository)"
} finally {
  Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
}
