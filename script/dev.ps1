# Dev launcher: frontend dev server + teacher + N test students (service + agent each) on this PC.
#   .\script\dev.ps1            # teacher + 1 student
#   .\script\dev.ps1 -Students 3
param([int]$Students = 1)
$root = Split-Path $PSScriptRoot -Parent
Push-Location "$root\frontend"
if (-not (Test-Path node_modules)) { npm install }
Pop-Location
cargo build -p lanlab-teacher -p lanlab-student -p lanlab-studentd --manifest-path "$root\Cargo.toml"
if ($LASTEXITCODE) { exit $LASTEXITCODE }
$procs = @(Start-Process npx -ArgumentList "vite" -WorkingDirectory "$root\frontend" -PassThru -WindowStyle Minimized)
Start-Sleep 2
Start-Process "$root\target\debug\lanlab-teacher.exe"
for ($i = 1; $i -le $Students; $i++) {
  # LANLAB_PROFILE gives each test student its own IPC port and agent settings;
  # LANLAB_STUDENTD_DIR keeps its service config (pairing) apart and survives restarts
  $env:LANLAB_PROFILE = "$i"
  $env:LANLAB_STUDENTD_DIR = "$env:TEMP\lanlab-dev\studentd-$i"
  New-Item -ItemType Directory -Force $env:LANLAB_STUDENTD_DIR | Out-Null
  $procs += Start-Process "$root\target\debug\lanlab-studentd.exe" -ArgumentList "console" -PassThru -WindowStyle Minimized
  Start-Process "$root\target\debug\lanlab-student.exe"
}
Remove-Item Env:\LANLAB_PROFILE, Env:\LANLAB_STUDENTD_DIR
Write-Host "Running. Close the windows, then stop the dev server and services: Stop-Process -Id $($procs.Id -join ',')"
