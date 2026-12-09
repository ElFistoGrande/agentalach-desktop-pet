# Run on an isolated Windows runner. Exercise the shipped v0.3.20 signer and the actual installer.
param([Parameter(Mandatory)][string]$Candidate)

$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true') { throw 'This install test requires a disposable Actions runner' }
$saveDir = Join-Path $env:APPDATA 'dev.local.desktop-pet'
if (Test-Path $saveDir) { throw 'Expected a clean runner profile' }
$save = Join-Path $saveDir 'save.json'
$destination = Join-Path $env:RUNNER_TEMP 'PetSmoke'
$exe = Join-Path $destination 'Agentalach.exe'

function Install-Pet($setup) {
    $install = Start-Process $setup -ArgumentList "/S /D=$destination" -Wait -PassThru
    if ($install.ExitCode) { throw "Setup exited with $($install.ExitCode)" }
}
function Read-NextSave([scriptblock]$accept) {
    $pet = Start-Process $exe -PassThru
    try {
        $deadline = (Get-Date).AddSeconds(90)
        while ((Get-Date) -lt $deadline) {
            if ($pet.HasExited) { throw "Pet exited with $($pet.ExitCode)" }
            $record = Get-Content $save -Raw | ConvertFrom-Json
            if (& $accept $record) { return $record }
            Start-Sleep -Milliseconds 250
        }
        throw 'Timed out waiting for a fresh save'
    } finally {
        if (!$pet.HasExited) { Stop-Process -Id $pet.Id; $pet.WaitForExit() }
    }
}
function Confirm-Signature($record) {
    $spki = [Convert]::FromHexString("3059301306072A8648CE3D020106082A8648CE3D030107034200" + $record.pub)
    $verifier = [Security.Cryptography.ECDsa]::Create()
    try {
        $used = 0
        $verifier.ImportSubjectPublicKeyInfo($spki, [ref]$used)
        $message = [Text.Encoding]::UTF8.GetBytes("desktop-pet save v2`n" + $record.save)
        if (!$verifier.VerifyData($message, [Convert]::FromHexString($record.sig), [Security.Cryptography.HashAlgorithmName]::SHA256, [Security.Cryptography.DSASignatureFormat]::Rfc3279DerSequence)) {
            throw 'Invalid device signature'
        }
    } finally { $verifier.Dispose() }
}

$baseline = Join-Path $env:RUNNER_TEMP 'Agentalach-0.3.20.exe'
Invoke-WebRequest 'https://github.com/ElFistoGrande/agentalach-desktop-pet/releases/download/v0.3.20/Agentalach-x64-setup.exe' -OutFile $baseline
if ((Get-FileHash $baseline).Hash -ne 'c8da2b74334526859129b1010367fa166f41452a666c2dbccbb5f6f223947017') { throw 'Baseline installer digest mismatch' }
Install-Pet $baseline
New-Item -ItemType Directory -Path $saveDir -Force | Out-Null
@{saveVersion=4; currency=315; lastSeen=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); board=@{seen=0; name='Migration test'}} | ConvertTo-Json -Depth 4 | Set-Content $save -Encoding utf8NoBOM
$old = Read-NextSave {param($r) $r.sig -match '^[0-9a-f]{64}$'}
$before = $old.save | ConvertFrom-Json
if ($before.saveVersion -ne 10 -or $before.currency -lt 315 -or !$before.board.id) { throw 'Invalid v0.3.20 baseline' }

Install-Pet $Candidate
if ((Get-Item $exe).VersionInfo.ProductName -ne 'Agentalach') { throw 'Unexpected executable product name' }
$new = Read-NextSave {param($r) $r.alg -eq 'p256'}
Confirm-Signature $new
$after = $new.save | ConvertFrom-Json
if ($after.saveVersion -lt 11 -or $before.board.id -ne $after.board.id -or $before.name -ne $after.name -or $before.currency -gt $after.currency) {
    throw 'Upgrading lost pet identity or progress'
}
$again = Read-NextSave {param($r) $r.alg -eq 'p256' -and ($r.save | ConvertFrom-Json).lastSeen -gt $after.lastSeen}
Confirm-Signature $again
if ($again.pub -ne $new.pub -or ($again.save | ConvertFrom-Json).currency -lt $after.currency) { throw 'Signing identity or progress changed after restart' }
$meta = Get-Content (Join-Path $saveDir 'save-key.json') -Raw | ConvertFrom-Json
if (!$meta.sealed) { throw 'Legacy migration did not seal' }
Write-Output ("Verified v0.3.20 migration and restart using the " + [Text.Encoding]::ASCII.GetString([Convert]::FromHexString($meta.key)) + " provider.")
