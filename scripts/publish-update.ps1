[CmdletBinding()]
param(
    [string]$Version,
    [string]$Notes = '常规优化与问题修复',
    [string]$MinSupportedVersion,
    [switch]$SkipBuild,
    [switch]$DryRun,
    [switch]$CandidateOnly,
    [switch]$PromoteCandidate,
    [switch]$PassThru,
    [string]$SshTarget = $env:SYNCSTAGE_UPDATE_SSH,
    [string]$RemoteDir = $env:SYNCSTAGE_UPDATE_DIR,
    [string]$BaseUrl = 'https://cinema.superbingbing.cn:12443/updates',
    [string]$PrivateKeyPath = "$env:APPDATA\SyncStage3D-Release\update-signing-private.pem"
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'workstation.ps1')
. (Join-Path $PSScriptRoot 'assert-client-artifact.ps1')
$repo = Split-Path -Parent $PSScriptRoot
$desktop = Join-Path $repo 'desktop'
$cargoToml = Join-Path $desktop 'Cargo.toml'
$webDist = Join-Path $repo 'web\dist'
$output = Join-Path $repo 'data\updates'
$utf8 = [Text.UTF8Encoding]::new($false)

$nativeVersion = [regex]::Match((Get-Content -Raw -LiteralPath $cargoToml), '(?m)^version\s*=\s*"([^"]+)"').Groups[1].Value
$webVersion = (Get-Content -Raw -LiteralPath (Join-Path $repo 'web/package.json') | ConvertFrom-Json).version
$policyVersion = (Get-Content -Raw -LiteralPath (Join-Path $repo 'server/src/clientPolicy.json') | ConvertFrom-Json).minSupportedVersion
if (-not $Version) { $Version = $nativeVersion }
if (-not $MinSupportedVersion) { $MinSupportedVersion = $policyVersion }
if ($Version -cne $nativeVersion -or $Version -cne $webVersion -or $MinSupportedVersion -cne $policyVersion) {
    throw 'Align Cargo.toml, web/package.json and server/src/clientPolicy.json before publishing.'
}
$versionPattern = '^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\z'
if ($Version -notmatch $versionPattern -or $MinSupportedVersion -notmatch $versionPattern) {
    throw 'Version and MinSupportedVersion must use major.minor.patch.'
}
if ([version]$MinSupportedVersion -lt [version]'5.3.0') {
    throw 'The first account-enabled client is 5.3.0. Older clients cannot join.'
}
if ([version]$MinSupportedVersion -gt [version]$Version) {
    throw 'MinSupportedVersion must be less than or equal to Version.'
}
$BaseUrl = $BaseUrl.TrimEnd('/')
if ($CandidateOnly -and $PromoteCandidate) { throw 'Choose staging or promotion.' }
if (($CandidateOnly -or $PromoteCandidate) -and $BaseUrl -cne 'https://cinema.superbingbing.cn:12443/updates') { throw 'Managed updates require the built-in update origin.' }
$candidates = Join-Path $output "candidates\$Version"
if ($CandidateOnly -and $DryRun) { $candidates = Join-Path $output ('rehearsal\' + [guid]::NewGuid().ToString('N')) }
if ($CandidateOnly) { $output = $candidates }
if (-not $DryRun -and -not $CandidateOnly -and -not $PromoteCandidate -and (Test-Path -LiteralPath $candidates)) {
    throw 'Use -PromoteCandidate for a managed release.'
}
$baseUri = [uri]$BaseUrl
if (-not $baseUri.IsAbsoluteUri -or $baseUri.Scheme -ne 'https' -or $baseUri.UserInfo -or $baseUri.Query -or $baseUri.Fragment) {
    throw 'BaseUrl must be an HTTPS URL without credentials, a query, or a fragment.'
}
if (-not $DryRun) {
    $settings = Get-SyncStageWorkstation
    if (-not $SshTarget -and -not $PSBoundParameters.ContainsKey('SshTarget')) { $SshTarget = $settings.SshTarget }
    if (-not $RemoteDir -and -not $PSBoundParameters.ContainsKey('RemoteDir')) { $RemoteDir = $settings.RemoteDir }
    if (-not $RemoteDir -or -not $SshTarget) {
        throw 'Configure SshTarget and RemoteDir before publishing. See docs/private-deployment.md.'
    }
    $RemoteDir = $RemoteDir.TrimEnd('/')
    if ($RemoteDir -notmatch '^/(?:[a-zA-Z0-9_.-]+/)*[a-zA-Z0-9_.-]+$' -or $RemoteDir -match '/\.{1,2}(/|$)') {
        throw 'RemoteDir must be an absolute directory using letters, numbers, dots, underscores, or hyphens.'
    }
    if (-not $SshTarget -or $SshTarget.StartsWith('-')) { throw 'SshTarget must be an SSH destination.' }
}
$keyFile = Get-Item -LiteralPath $PrivateKeyPath
if ($keyFile.PSIsContainer) { throw 'PrivateKeyPath must name an Ed25519 PEM file.' }

if (-not $SkipBuild -and -not $PromoteCandidate) {
    Initialize-SyncStageRust
    Push-Location -LiteralPath $repo
    try {
        & npm.cmd --prefix web run build
        if ($LASTEXITCODE -ne 0) { throw "Web build failed (exit $LASTEXITCODE)." }
    } finally {
        Pop-Location
    }
    Push-Location -LiteralPath $desktop
    try {
        & cargo build --release --locked
        if ($LASTEXITCODE -ne 0) { throw "Rust build failed (exit $LASTEXITCODE)." }
    } finally {
        Pop-Location
    }
}

$exe = Join-Path $desktop 'target\release\SyncStage3D.exe'
foreach ($required in @($exe, (Join-Path $webDist 'index.html'))) {
    if (-not (Test-Path -LiteralPath $required -PathType Leaf)) { throw "Missing build output: $required" }
}

if ([Diagnostics.FileVersionInfo]::GetVersionInfo($exe).FileVersion -cne $Version) {
    throw 'The built player version differs from the update target. Rebuild before signing.'
}

Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
[void][IO.Directory]::CreateDirectory($output)
$patchName = "SyncStage3D-patch-$Version.zip"
$zipPath = Join-Path $output $patchName
$manifestPath = Join-Path $output 'latest.json'
$id = [guid]::NewGuid().ToString('N')
$pendingZip = Join-Path $output "$id.zip.tmp"
$pendingManifest = Join-Path $output "$id.json.tmp"
$metadata = Join-Path $output "$id.metadata.tmp"

function Move-ReleaseFile([string]$Source, [string]$Destination) {
    if ([IO.File]::Exists($Destination)) {
        [IO.File]::Replace($Source, $Destination, [NullString]::Value)
    } else {
        [IO.File]::Move($Source, $Destination)
    }
}

$publishLock = [IO.File]::Open((Join-Path $output '.publish.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
try {
    $candidateZip = Join-Path $candidates $patchName
    if ($PromoteCandidate) {
        [IO.File]::Copy($candidateZip, $pendingZip)
    } elseif ($CandidateOnly -and (Test-Path -LiteralPath $candidateZip)) {
        # Retrying after a transport failure must upload the same bytes.
        [IO.File]::Copy($candidateZip, $pendingZip)
    } else {
        $archive = [IO.Compression.ZipFile]::Open($pendingZip, [IO.Compression.ZipArchiveMode]::Create)
        try {
            $level = [IO.Compression.CompressionLevel]::Optimal
            $null = [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $exe, 'SyncStage3D.exe', $level)
            foreach ($file in Get-ChildItem -LiteralPath $webDist -Recurse -Force) {
                if (($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -and ($file.PSIsContainer -or $file.LinkType)) {
                    throw "Web build contains a linked file or directory: $($file.FullName)"
                }
                if ($file.PSIsContainer) { continue }
                Assert-ClientArtifact $file
                $relative = $file.FullName.Substring($webDist.Length + 1).Replace('\', '/')
                $null = [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $file.FullName, "resources/web-dist/$relative", $level)
            }
        } finally {
            $archive.Dispose()
        }
    }

    $null = Get-ClientArchiveEntries $pendingZip '' $Version
    $release = [ordered]@{
        version = $Version
        minSupportedVersion = $MinSupportedVersion
        publishedAt = [DateTime]::UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'")
        notes = $Notes
    }
    [IO.File]::WriteAllText($metadata, ($release | ConvertTo-Json -Compress), $utf8)
    @'
const crypto = require('node:crypto');
const fs = require('node:fs');
const [zipPath, metadataPath, manifestPath, patchUrl, keyPath] = process.argv.slice(2);

async function main() {
  const privateKey = crypto.createPrivateKey(fs.readFileSync(keyPath));
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('Expected an Ed25519 release key');

  const hash = crypto.createHash('sha256');
  let size = 0;
  for await (const chunk of fs.createReadStream(zipPath)) {
    hash.update(chunk);
    size += chunk.length;
  }
  const digest = hash.digest();
  const signature = crypto.sign(null, digest, privateKey);
  const release = JSON.parse(fs.readFileSync(metadataPath, 'utf8'));
  release.patch = { url: patchUrl, sha256: digest.toString('hex'), signature: signature.toString('base64'), size };
  const policy = ['SyncStage-Update-v1',release.version,release.minSupportedVersion,'patch',size,release.patch.sha256].join('\n');
  release.policySignature = crypto.sign(null, Buffer.from(policy), privateKey).toString('base64');
  fs.writeFileSync(manifestPath, JSON.stringify(release, null, 2) + '\n', 'utf8');
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
'@ | & node - $pendingZip $metadata $pendingManifest "$BaseUrl/$patchName" $keyFile.FullName
    if ($LASTEXITCODE -ne 0) { throw "Update signing failed (exit $LASTEXITCODE)." }

    $signed = Get-Content -Raw -Encoding UTF8 -LiteralPath $pendingManifest | ConvertFrom-Json
    if ($PromoteCandidate) {
        $original = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $candidates 'latest.json') | ConvertFrom-Json
        if ($original.policySignature -cne $signed.policySignature) { throw 'Candidate policy mismatch.' }
    }
    if ($CandidateOnly) {
        $ticket = [ordered]@{ version=$Version; minSupportedVersion=$MinSupportedVersion; policySignature=$signed.policySignature
            patch=($signed.patch | Select-Object size,sha256,signature) }
        [IO.File]::WriteAllText((Join-Path $output 'ticket.json'), ($ticket | ConvertTo-Json -Compress), $utf8)
    }
    Move-ReleaseFile $pendingZip $zipPath
    Move-ReleaseFile $pendingManifest $manifestPath
    Write-Host "Signed patch: $zipPath ($((Get-Item -LiteralPath $zipPath).Length) bytes)"
    Write-Host "Manifest: $manifestPath"

    if ($DryRun -and $PassThru) { [pscustomobject]@{ Patch=$zipPath; Manifest=$manifestPath } }
    if (-not $DryRun) {
        Invoke-SyncStageReleaseBackup -Target $SshTarget -UpdatesDirectory $RemoteDir
        # Upload to the update directory under a temporary name so a retry never
        # serves a partial ZIP at its public path. Promote the manifest last.
        $remoteZip = "$RemoteDir/.$patchName.$id.tmp"
        & scp -o BatchMode=yes $zipPath "${SshTarget}:$remoteZip"
        if ($LASTEXITCODE -ne 0) { throw "Patch upload failed (exit $LASTEXITCODE)." }
        $digest = $signed.patch.sha256
        if ($digest -cnotmatch '^[a-f0-9]{64}$') { throw 'Invalid digest.' }
        # Hard-link atomically without replacing a version already in circulation.
        $verify = "echo '$digest  $remoteZip' | sha256sum -c -"
        $commit = "ln '$remoteZip' '$RemoteDir/$patchName' || echo '$digest  $RemoteDir/$patchName' | sha256sum -c -"
        & ssh -o BatchMode=yes $SshTarget "$verify && ( $commit ) && unlink '$remoteZip'"
        if ($LASTEXITCODE -ne 0) { throw 'Remote package differs or verification failed.' }
        if ($CandidateOnly) { Write-Host 'Staged ZIP only. Use ticket.json in version management.'; return }
        if ($PromoteCandidate) {
            $nonce = [guid]::NewGuid().ToString('N')
            $state = Invoke-RestMethod -Uri ($baseUri.GetLeftPart([UriPartial]::Authority) + "/lab/api/updates/stable?nonce=$nonce") -TimeoutSec 10 -MaximumRedirection 0
            if ($state.channel -cne 'stable' -or $state.nonce -cne $nonce -or $state.paused -ne $false -or $state.percent -ne 100 -or $state.target.policySignature -cne $signed.policySignature) { throw 'Stable release not confirmed.' }
        }
        & scp -o BatchMode=yes $manifestPath "${SshTarget}:$RemoteDir/.$id.json.tmp"
        if ($LASTEXITCODE -ne 0) { throw "Manifest upload failed (exit $LASTEXITCODE)." }
        & ssh -o BatchMode=yes $SshTarget "mv '$RemoteDir/.$id.json.tmp' '$RemoteDir/latest.json'"
        if ($LASTEXITCODE -ne 0) { throw "Release publication failed (exit $LASTEXITCODE)." }
        Write-Host "Published $BaseUrl/latest.json"
    }
} finally {
    $publishLock.Dispose()
    foreach ($temporary in @($pendingZip, $pendingManifest, $metadata)) {
        [IO.File]::Delete($temporary)
    }
}
