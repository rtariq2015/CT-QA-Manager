# CI only. Create disposable virtual media, never select a pre-existing disk.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows' -or $env:GITHUB_REF -ne 'refs/heads/test/ctqa60-win-20261221') { throw 'Use the isolated Windows test branch' }
$base = Join-Path $env:RUNNER_TEMP ("ctqa-portable-" + [guid]::NewGuid())
New-Item -Type Directory -Path $base | Out-Null
$compiler = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$recoveryTest = Join-Path $base 'DriveRecoveryTest.exe'
& $compiler /nologo /main:DriveRecoveryTest "/out:$recoveryTest" (Join-Path $PWD 'scripts\NetworkLogin.cs') (Join-Path $PSScriptRoot 'DriveRecoveryTest.cs')
if ($LASTEXITCODE -ne 0) { throw 'Drive recovery tests failed to compile' }
& $recoveryTest
if ($LASTEXITCODE -ne 0) { throw 'Drive recovery safeguards failed' }
$template = Join-Path $base 'seed'
Copy-Item -LiteralPath (Join-Path $PWD 'electron-release/CT QA Manager-win32-x64') -Destination $template -Recurse
function Test-Update($Folder) {
  $updater = Join-Path $PWD 'electron-release/CT QA Manager Update/Update-CT-QA-Manager.exe'
  $meta = Join-Path $Folder 'resources/app/package.json'
  $exe = Join-Path $Folder 'CT QA Manager.exe'
  $original = Get-FileHash -LiteralPath $exe
  $db = Join-Path $Folder 'QA State/ctqa.sqlite'
  $before = (Get-FileHash -LiteralPath $db).Hash
  $old = Get-Content -LiteralPath $meta -Raw | ConvertFrom-Json
  $newVersion = $old.version
  $old.version = if ($Folder -like '*CT QA local') { '6.0.8' } else { '6.8.2' }
  $old | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $meta
  $previous = (Get-FileHash -LiteralPath $meta).Hash
  if ($Folder -like '*CT QA local') {
    $handle = [IO.File]::OpenRead($exe)
    try {
      & $updater $Folder
      if (!$LASTEXITCODE) {throw 'Updater accepted locked launcher'}
    } finally { $handle.Dispose() }
    if ((Get-FileHash -LiteralPath $meta).Hash -ne $previous) {throw 'Locked install changed'}
    $payload = Join-Path (Split-Path $updater) 'resources/app/package.json'
    $saved = [IO.File]::ReadAllBytes($payload)
    try {
      Add-Content -LiteralPath $payload -Value ' '
      & $updater $Folder
      if (!$LASTEXITCODE) {throw 'Updater accepted modified payload'}
    } finally { [IO.File]::WriteAllBytes($payload,$saved) }
    if ((Get-FileHash -LiteralPath $meta).Hash -ne $previous) {throw 'Damaged payload changed installation'}
  }
  & $updater $Folder
  if ($LASTEXITCODE -or (Get-Content -LiteralPath $meta -Raw | ConvertFrom-Json).version -ne $newVersion) {throw 'Upgrade failed'}
  $backup = @(Get-ChildItem -LiteralPath $Folder -Directory -Filter 'Program backup *' | Where-Object {Test-Path -LiteralPath (Join-Path $_.FullName 'launcher.bin')})
  if ($backup.Count -ne 1 -or (Get-FileHash -LiteralPath (Join-Path $backup[0].FullName 'launcher.bin')).Hash -ne $original.Hash -or
      (Get-FileHash -LiteralPath (Join-Path $backup[0].FullName 'app/package.json')).Hash -ne $previous) {throw 'Backup mismatch'}
  & $updater $Folder
  if (!$LASTEXITCODE) {throw 'Updater accepted same version'}
  $global:LASTEXITCODE = 0
  if ((Get-FileHash -LiteralPath $db).Hash -ne $before) {throw 'Database changed during update'}
  Write-Host 'PASS offline update, backup, same version refusal and preserved database'
}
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
  $exe = Join-Path $Folder 'CT QA Manager.exe'
  $p = Start-Process -FilePath $exe -ArgumentList "--user-data-dir=`"$profile`" --remote-debugging-address=127.0.0.1 --remote-debugging-port=$port --disable-background-networking" -PassThru
  try {
    Invoke-Check $Mode $Folder $port
    $p.Refresh()
    if ($p.HasExited -or !$p.CloseMainWindow() -or !$p.WaitForExit(30000) -or $p.ExitCode -ne 0) { throw 'Packaged shutdown failed' }
  } finally {
    if (!$p.HasExited) { Stop-Process -Id $p.Id -Force }
  }
  if ($Mode -eq 'reopen') { Invoke-Check 'verify' $Folder 'refreshed' }
  else { Invoke-Check 'verify' $Folder 'undone' }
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
    $base = Join-Path $base "ctqa-portable-$Format"
    New-Item -Type Directory -Path $base | Out-Null
    Copy-Item -LiteralPath (Join-Path $PWD 'electron-release/CT QA Manager-win32-x64') -Destination $folder -Recurse
    Invoke-Check 'prepare' $folder 'portable'
    $initialLetter = $volume.DriveLetter
    Test-Update $folder
    Invoke-Check 'verify' $folder 'filed'
    Open-Populated $folder 'undo'
    Dismount-DiskImage -ImagePath $image
    $disk = Mount-TestImage $image
    $part = $disk | Get-Partition | Where-Object { $_.Size -gt 1GB }
    if (!$part.DriveLetter) { $part | Add-PartitionAccessPath -AssignDriveLetter; $part = $disk | Get-Partition | Where-Object { $_.Size -gt 1GB } }
    $volume = $part | Get-Volume
    if ($volume.FileSystem -ne $Format -or !$volume.DriveLetter -or $volume.FileSystemLabel -ne 'CTQATEST') {throw 'Remount mismatch'}
    if ($volume.DriveLetter -eq $initialLetter) {
      $taken = @(Get-PSDrive -PSProvider FileSystem | ForEach-Object { $_.Name })
      $unused = 90..70 | ForEach-Object { [string][char]$_ } | Where-Object { $_ -notin $taken } | Select-Object -First 1
      if (!$unused -or $part.DiskNumber -ne $disk.Number -or $part.DriveLetter -ne $initialLetter) { throw 'Unexpected test partition' }
      Set-Partition -InputObject $part -NewDriveLetter $unused
      $volume = Get-Volume -DriveLetter $unused
    }
    if ($volume.DriveLetter -eq $initialLetter -or $volume.FileSystemLabel -ne 'CTQATEST') {throw 'Drive letter did not change'}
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
      Test-Update $local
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
