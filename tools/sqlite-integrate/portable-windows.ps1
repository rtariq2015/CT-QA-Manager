# CI only. Create disposable virtual media, never select a pre-existing disk.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows' -or $env:GITHUB_REF -ne 'refs/heads/test/ctqa60-win-20261221') { throw 'Use the isolated Windows test branch' }
$base = Join-Path $env:RUNNER_TEMP ("ctqa-portable-" + [guid]::NewGuid())
New-Item -Type Directory -Path $base | Out-Null
$template = Join-Path $base 'seed'
Copy-Item -LiteralPath (Join-Path $PWD 'electron-release/CT QA Manager 6 Beta-win32-x64') -Destination $template -Recurse
function Invoke-Check($Mode,$Folder,$Value) {
  node tools/sqlite-integrate/portable-windows.cjs $Mode $base $Folder $Value
  if ($LASTEXITCODE -ne 0) { throw "Check failed: $Mode" }
}
function Open-Populated($Folder,$Mode) {
  $profile = Join-Path $base ([guid]::NewGuid().ToString())
  $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback,0)
  $listener.Start()
  $port = $listener.LocalEndpoint.Port
  $listener.Stop()
  $exe = Join-Path $Folder 'CT QA Manager 6 Beta.exe'
  $p = Start-Process -FilePath $exe -ArgumentList "--user-data-dir=`"$profile`" --remote-debugging-address=127.0.0.1 --remote-debugging-port=$port --disable-background-networking" -PassThru
  try {
    Invoke-Check $Mode $Folder $port
    $p.Refresh()
    if ($p.HasExited -or !$p.CloseMainWindow() -or !$p.WaitForExit(30000) -or $p.ExitCode -ne 0) { throw 'Packaged shutdown failed' }
  } finally {
    if (!$p.HasExited) { Stop-Process -Id $p.Id -Force }
  }
  Invoke-Check 'verify' $Folder 'undone'
}
function Mount-TestImage($Image) {
  Mount-DiskImage -ImagePath $Image | Out-Null
  $mounted = Get-DiskImage -ImagePath $Image
  $disk = $mounted | Get-Disk
  if (!$mounted.Attached -or $mounted.ImagePath -ne $Image -or $disk.IsBoot -or $disk.IsSystem -or $disk.Size -ne 2GB -or ([string]$disk.BusType -replace ' ','') -ne 'FileBackedVirtual') { throw 'Cannot verify newly created VHD' }
  return $disk
}
function Test-FileSystem($Format) {
  $image = Join-Path $base "$Format.vhdx"
  $scriptFile = Join-Path $base "$Format.txt"
  if (Test-Path -LiteralPath $image) {throw 'Expected unused image name'}
  Set-Content -LiteralPath $scriptFile -Encoding ascii -Value "create vdisk file=`"$image`" maximum=2048 type=expandable"
  diskpart.exe /s $scriptFile
  if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $image)) { throw 'VHD creation failed' }
  try {
    $disk = Mount-TestImage $image
    if ($disk.PartitionStyle -ne 'RAW' -or $disk.NumberOfPartitions -ne 0) {throw 'Fresh unpartitioned virtual disk required'}
    $initialized = Initialize-Disk -InputObject $disk -PartitionStyle MBR -PassThru
    $partition = $initialized | New-Partition -UseMaximumSize -AssignDriveLetter
    if ($partition.DiskNumber -ne $disk.Number) {throw 'Virtual disk mismatch'}
    $volume = Format-Volume -Partition $partition -FileSystem $Format -NewFileSystemLabel "CTQATEST" -Confirm:$false
    if ($volume.FileSystem -ne $Format -or !$volume.DriveLetter) {throw 'Filesystem mismatch'}
    $folder = "$($volume.DriveLetter):\CT QA portable"
    Copy-Item -LiteralPath $template -Destination $folder -Recurse
    Invoke-Check 'verify' $folder 'filed'
    Open-Populated $folder 'undo'
    Dismount-DiskImage -ImagePath $image
    $disk = Mount-TestImage $image
    $part = $disk | Get-Partition | Where-Object { $_.Size -gt 1GB }
    if (!$part.DriveLetter) { $part | Add-PartitionAccessPath -AssignDriveLetter; $part = $disk | Get-Partition | Where-Object { $_.Size -gt 1GB } }
    $volume = $part | Get-Volume
    if ($volume.FileSystem -ne $Format -or !$volume.DriveLetter -or $volume.FileSystemLabel -ne 'CTQATEST') {throw 'Remount mismatch'}
    Open-Populated "$($volume.DriveLetter):\CT QA portable" 'reopen'
  } finally {
    if ((Get-DiskImage -ImagePath $image).Attached) { Dismount-DiskImage -ImagePath $image }
  }
}
Invoke-Check 'prepare' $template 'seed'
$failed = @()
foreach ($format in @('NTFS','FAT32','exFAT')) {
  try {
    Write-Host "Starting $format populated library"
    if ($format -eq 'NTFS') {
      $local = Join-Path $base 'CT QA local'
      if ((Get-Volume -DriveLetter ($local.Substring(0,1))).FileSystem -ne 'NTFS') {throw 'NTFS baseline unavailable'}
      Copy-Item -LiteralPath $template -Destination $local -Recurse
      Invoke-Check 'verify' $local 'filed'
      Open-Populated $local 'undo'
      Open-Populated $local 'reopen'
    } else { Test-FileSystem $format }
    Write-Host "PASS $format populated library"
  } catch {
    $failed += $format
    Write-Host "FAIL $format $($_.Exception.Message) $($_.ScriptStackTrace)"
  }
}
if ($failed.Count) {throw "Failed filesystems: $failed"}
