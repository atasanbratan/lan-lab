# Dev launcher: frontend dev server + teacher + N test students on this PC.
#   .\script\dev.ps1            # teacher + 1 student
#   .\script\dev.ps1 -Students 3
param([int]$Students = 1)
$root = Split-Path $PSScriptRoot -Parent
Push-Location "$root\frontend"
if (-not (Test-Path node_modules)) { npm install }
Pop-Location
cargo build -p lanlab-teacher -p lanlab-student --manifest-path "$root\Cargo.toml"
if ($LASTEXITCODE) { exit $LASTEXITCODE }
$vite = Start-Process npx -ArgumentList "vite" -WorkingDirectory "$root\frontend" -PassThru -WindowStyle Minimized
Start-Sleep 2
Start-Process "$root\target\debug\lanlab-teacher.exe"
for ($i = 1; $i -le $Students; $i++) {
  # LANLAB_PROFILE gives each test student its own config and machine id
  $env:LANLAB_PROFILE = "$i"
  Start-Process "$root\target\debug\lanlab-student.exe"
}
Remove-Item Env:\LANLAB_PROFILE
Write-Host "Running. Close the windows, then stop the dev server: Stop-Process -Id $($vite.Id)"
