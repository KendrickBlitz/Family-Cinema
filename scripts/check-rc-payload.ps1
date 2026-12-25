[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$PortableZip,
    [Parameter(Mandatory)][string]$PatchZip,
    [Parameter(Mandatory)][string]$Manifest
)
# Offline consistency check only. Distribution still requires client signature
# verification and an approved publisher. Never extract untrusted ZIP entries.
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'assert-client-artifact.ps1')
Add-Type -AssemblyName System.IO.Compression.FileSystem
$policy=Get-Content -Raw -Encoding UTF8 -LiteralPath $Manifest | ConvertFrom-Json
$base=Split-Path $PSScriptRoot -Parent
$web=(Get-Content -Raw -LiteralPath (Join-Path $base 'web/package.json') | ConvertFrom-Json).version
$floor=(Get-Content -Raw -LiteralPath (Join-Path $base 'server/src/clientPolicy.json') | ConvertFrom-Json).minSupportedVersion
if ($policy.version -cne $web -or $policy.minSupportedVersion -cne $floor) {throw 'Version or policy mismatch'}
$patchHash=(Get-FileHash -LiteralPath $PatchZip).Hash
if ($patchHash -ne $policy.patch.sha256 -or (Get-Item -LiteralPath $PatchZip).Length -ne $policy.patch.size) {throw 'Patch digest or size mismatch'}
if (-not $policy.patch.signature -or -not $policy.policySignature) {throw 'Missing signature metadata'}
$full=Get-ClientArchiveEntries $PortableZip 'SyncStage3D/' $web
$patch=Get-ClientArchiveEntries $PatchZip '' $web
foreach ($n in 'LICENSE','resources/bin/livekit-server.exe') {
    if (-not $full.ContainsKey($n)) {throw "Missing $n"}
}
$shared=@($full.Keys|Where-Object {$_ -eq 'SyncStage3D.exe' -or $_ -like 'resources/web-dist/*'})
if ($shared.Count -ne $patch.Count) { throw 'Mismatched file count' }
foreach ($n in $shared) {if ($full[$n] -ne $patch[$n]) {throw "Mismatched $n"}}
[pscustomobject]@{Version=$web;PortableFiles=$full.Count;MatchingPatchFiles=$patch.Count;PortableSHA256=(Get-FileHash -LiteralPath $PortableZip).Hash;PatchSHA256=$patchHash}
