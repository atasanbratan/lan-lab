# Creates the Hyper-V test lab: one private classroom switch and two student VMs.
# Run as a member of "Hyper-V Administrators" (or as admin). Safe to re-run: existing items are kept.
# Usage: .\tools\lab\new-lab.ps1 -WinIso D:\Win11.iso -LinuxIso D:\Zorin.iso [-Dir F:\lanlab-vms]
param(
  [Parameter(Mandatory)] [string]$WinIso,
  [Parameter(Mandatory)] [string]$LinuxIso,
  [string]$LinuxName = "LanLab-Zorin",  # pick another name if an old VM of this name is stuck
  [string]$Dir = "F:\lanlab-vms",
  [string]$Switch = "LanLab-Class"
)
$ErrorActionPreference = "Stop"
foreach ($iso in $WinIso, $LinuxIso) { if (-not (Test-Path $iso)) { throw "Not found: $iso" } }
New-Item -ItemType Directory -Force $Dir | Out-Null

# Private switch = one classroom switch. The host gets a vNIC on it so the teacher app can run on the host.
if (-not (Get-VMSwitch -Name $Switch -ErrorAction SilentlyContinue)) {
  New-VMSwitch -Name $Switch -SwitchType Internal | Out-Null
  Write-Host "Created switch $Switch"
}

function New-LabVM($Name, $Iso, $DiskGB, [switch]$Windows) {
  if (Get-VM -Name $Name -ErrorAction SilentlyContinue) { Write-Host "$Name exists, kept"; return }
  $vhd = Join-Path $Dir "$Name.vhdx"
  New-VM -Name $Name -Generation 2 -MemoryStartupBytes 4GB -NewVHDPath $vhd -NewVHDSizeBytes ($DiskGB * 1GB) `
    -SwitchName "Default Switch" -Path $Dir | Out-Null
  Set-VM -Name $Name -ProcessorCount 2 -DynamicMemory -MemoryMinimumBytes 2GB -MemoryMaximumBytes 4GB `
    -AutomaticCheckpointsEnabled $false -CheckpointType Standard
  if ($Windows) {
    Set-VMFirmware -VMName $Name -SecureBootTemplate MicrosoftWindows
    Set-VMKeyProtector -VMName $Name -NewLocalKeyProtector
    Enable-VMTPM -VMName $Name   # Windows 11 setup requires a TPM
  } else {
    Set-VMFirmware -VMName $Name -SecureBootTemplate MicrosoftUEFICertificateAuthority
  }
  # Second NIC on the classroom switch; the first (Default Switch, NAT) gives internet during OS install.
  Add-VMNetworkAdapter -VMName $Name -SwitchName $Switch -Name "Class"
  $dvd = Add-VMDvdDrive -VMName $Name -Path $Iso -Passthru
  Set-VMFirmware -VMName $Name -FirstBootDevice $dvd
  Write-Host "Created $Name ($DiskGB GB disk) from $Iso"
}

New-LabVM "LanLab-Win11" $WinIso 64 -Windows
New-LabVM $LinuxName $LinuxIso 40
Get-VM LanLab-* | Select-Object Name, State, @{n="MemoryGB";e={$_.MemoryStartup/1GB}} | Format-Table -AutoSize
