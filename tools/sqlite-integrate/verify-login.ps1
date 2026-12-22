# Never use a pre-existing account, profile or share. No firewall or policy changes.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:CTQA_RUNNER_TYPE -ne 'github-hosted' -or
    $env:RUNNER_OS -ne 'Windows' -or $env:GITHUB_REF -ne 'refs/heads/test/ctqa60-win-20261221') {
  throw 'Disposable hosted Windows test runner required'
}
$id = 'qa' + [guid]::NewGuid().ToString('N').Substring(0,12)
$base = Join-Path $env:RUNNER_TEMP $id
$share = Join-Path $base 'fixture'
$account = "$env:COMPUTERNAME\$id"
$copy = Join-Path $base 'app'
$created = $false
$shared = $false
New-Item -ItemType Directory -Path $base | Out-Null
try {
  New-Item -ItemType Directory -Path $share, "$base/profile" | Out-Null
  Set-Content -LiteralPath "$share/fixture.txt" -Value $id -Encoding ascii
  Copy-Item -LiteralPath 'electron-release/CT QA Manager-win32-x64' -Destination $copy -Recurse
  Copy-Item -LiteralPath "$PSScriptRoot/verify-login.cjs" -Destination "$copy/resources/app/electron/main.cjs" -Force
  $env:CTQA_TEST_ID = $id
  $secret = [Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)) + 'a9!Q'
  $user = New-LocalUser -Name $id -Password (ConvertTo-SecureString $secret -AsPlainText -Force)
  $created = $true
  $group = Get-LocalGroup -SID 'S-1-5-32-545'
  if (!(Get-LocalGroupMember -Group $group | Where-Object { $_.SID -eq $user.SID })) {
    Add-LocalGroupMember -Group $group -Member $user
  }
  & icacls.exe $share /grant "$($account):(OI)(CI)RX" | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Fixture ACL failed' }
  New-SmbShare -Name $id -Path $share -ReadAccess $account -CachingMode None | Out-Null
  $shared = $true
  foreach ($phase in 'save','read','forgotten') {
    $env:CTQA_TEST_PHASE = $phase
    if ($phase -eq 'save') { $env:CTQA_FIXTURE = $secret; $secret = $null }
    $proc = Start-Process -FilePath "$copy/CT QA Manager.exe" -PassThru
    Remove-Item Env:CTQA_FIXTURE -ErrorAction SilentlyContinue
    if (!$proc.WaitForExit(30000)) { $proc.Kill(); throw "Timed out in $phase" }
    if ($phase -eq 'read' -and (Test-Path "$base/profile/decrypted")) { Write-Host 'PASS decrypted saved login in fresh process' }
    if ($proc.ExitCode -ge 10000) { throw "Windows share helper failed with code $($proc.ExitCode - 10000)" }
    if ($proc.ExitCode -ne 0) { throw "Credential check $phase failed with code $($proc.ExitCode)" }
    if ($phase -eq 'read') {
      $matchesAccount = Get-SmbSession | Where-Object { $_.ClientUserName -eq $account }
      if (!$matchesAccount) { throw 'Could not verify server-side test identity' }
    }
    Write-Host "PASS isolated Windows credential phase $phase"
  }
} finally {
  Remove-Item Env:CTQA_FIXTURE -ErrorAction SilentlyContinue
  try {
    if ($shared) { Remove-SmbShare -Name $id -Force }
  } finally {
    try { if ($created) { Remove-LocalUser -SID $user.SID } }
    finally { Remove-Item -LiteralPath $base -Recurse -Force }
  }
}
