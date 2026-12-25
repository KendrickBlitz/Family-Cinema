[CmdletBinding()]
param(
    [string]$OutDir = 'data\desktop-release\webview2-unpacked\SyncStage3D',
    [string]$ZipPath = 'data\SyncStage3D-Windows-x64-webview2.zip',
    [ValidateRange(1, [long]::MaxValue)]
    [long]$MaxUnpackedBytes = 105818059,
    [string]$RtxDirectory,
    [string]$GamingDirectory,
    [string]$CodecDirectory = $env:SYNCSTAGE_CODEC_DIR,
    [switch]$OnDemandCodec,
    [switch]$WithoutRtx,
    [string]$WebDistDirectory,
    [switch]$SkipWebBuild,
    [switch]$SkipRustBuild,
    [switch]$ApplyLzx,
    [switch]$SlimOnDemandYtDlp
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'assert-client-artifact.ps1')
$repo = Split-Path -Parent $PSScriptRoot
$data = Join-Path $repo 'data'
$bundleName = 'SyncStage3D'
if ($RtxDirectory) { throw 'Production builds use the native driver worker. SDK files are for isolated tests only.' }
if ($OnDemandCodec) { $CodecDirectory = $null }
if (-not $OnDemandCodec -and -not $CodecDirectory -and -not $SlimOnDemandYtDlp -and
    (Test-Path -LiteralPath (Join-Path $data 'codec38\codec\SyncStageDecode.exe') -PathType Leaf)) {
    $CodecDirectory = Join-Path $data 'codec38\codec'
}
if (-not $PSBoundParameters.ContainsKey('MaxUnpackedBytes')) {
    if ($GamingDirectory) { $MaxUnpackedBytes += 8MB }
    if ($CodecDirectory) { $MaxUnpackedBytes += 3MB }
}
$baselineBytes = 423272239
$baselineZipBytes = 184836798
$clusterBytes = 4096
$comparison = [StringComparison]::OrdinalIgnoreCase

function Resolve-BuildPath([string]$Path) {
    if (-not [IO.Path]::IsPathRooted($Path)) {
        $Path = Join-Path $repo $Path
    }
    $fullPath = [IO.Path]::GetFullPath($Path)
    if ($fullPath.Equals([IO.Path]::GetPathRoot($fullPath), $comparison)) {
        throw "Output cannot be a volume root: $fullPath"
    }
    return $fullPath
}

function Test-Within([string]$Path, [string]$Parent) {
    $prefix = $Parent.TrimEnd('\') + '\'
    return $Path.Equals($Parent, $comparison) -or $Path.StartsWith($prefix, $comparison)
}

function Assert-OutputPath([string]$Path) {
    if ((Test-Within $repo $Path) -or $Path.Equals($data, $comparison) -or
        ((Test-Within $Path $repo) -and -not (Test-Within $Path $data))) {
        throw "Output path must not replace the checkout or its source files: $Path"
    }
    foreach ($inputPath in @(
        (Join-Path $data 'desktop-release\bin'),
        (Join-Path $data 'desktop-release\dist-voice-fix'),
        (Join-Path $data 'SyncStage3D-Windows-x64-voice-fix.zip')
    )) {
        if ((Test-Within $inputPath $Path) -or (Test-Within $Path $inputPath)) {
            throw "Output path overlaps packaging inputs or the Phase 0 baseline: $Path"
        }
    }
    for ($ancestor = $Path; $ancestor; $ancestor = [IO.Path]::GetDirectoryName($ancestor)) {
        $item = Get-Item -LiteralPath $ancestor -Force -ErrorAction SilentlyContinue
        if ($item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw "Output path traverses a reparse point: $ancestor"
        }
    }
}

function Get-PackageItems([string]$Directory) {
    foreach ($item in Get-ChildItem -LiteralPath $Directory -Force) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
            # WOF-compressed files also have this flag. Only descend into plain directories.
            if ($item.PSIsContainer -or $item.LinkType) {
                throw "Package contains a linked file or directory: $($item.FullName)"
            }
        }
        $item
        if ($item.PSIsContainer) {
            Get-PackageItems $item.FullName
        }
    }
}

function Find-Prebuilt([string]$Name, [string[]]$Directories) {
    foreach ($directory in $Directories) {
        $candidate = Join-Path $directory $Name
        if (Test-Path -LiteralPath $candidate -PathType Leaf) {
            return $candidate
        }
    }
    throw "Missing $Name. Place the official Windows x64 prebuilt in $($Directories -join ' or ')."
}

function Format-Size([long]$Bytes) {
    return '{0:F2} MB ({1} bytes)' -f ($Bytes / 1MB), $Bytes
}

function Measure-SizeOnDisk([IO.FileInfo[]]$Files) {
    [long]$total = 0
    foreach ($file in $Files) {
        $bytes = [SyncStagePackage.NativeFileSize]::GetCompressedBytes($file.FullName)
        $total += [long][Math]::Ceiling($bytes / $clusterBytes) * $clusterBytes
    }
    return $total
}

$OutDir = (Resolve-BuildPath $OutDir).TrimEnd('\')
if ($SlimOnDemandYtDlp -and -not $PSBoundParameters.ContainsKey('ZipPath')) {
    $ZipPath = 'data\SyncStage3D-Windows-x64-webview2-slim.zip'
}
$ZipPath = Resolve-BuildPath $ZipPath
Assert-OutputPath $OutDir
Assert-OutputPath $ZipPath
if ((Test-Within $ZipPath $OutDir) -or (Test-Within $OutDir $ZipPath)) {
    throw 'The ZIP and unpacked output paths must be separate.'
}
if ((Test-Path -LiteralPath $OutDir -PathType Leaf) -or
    (Test-Path -LiteralPath $ZipPath -PathType Container)) {
    throw 'OutDir must be a directory and ZipPath must be a file.'
}

. (Join-Path $PSScriptRoot 'workstation.ps1')
Initialize-SyncStageRust
$desktop = Join-Path $repo 'desktop'
if ($WebDistDirectory -and -not $SkipWebBuild) { throw 'Custom web directory requires -SkipWebBuild' }
$webDist = if ($WebDistDirectory) { Resolve-BuildPath $WebDistDirectory } else { Join-Path $repo 'web\dist' }

if (-not $SkipWebBuild) {
    Push-Location -LiteralPath $repo
    try {
        & npm.cmd --prefix web run build
        if ($LASTEXITCODE -ne 0) { throw "Web build failed (exit $LASTEXITCODE)." }
    } finally {
        Pop-Location
    }
}
if (-not $SkipRustBuild) {
    Push-Location -LiteralPath $desktop
    try {
        & cargo build --release --locked
        if ($LASTEXITCODE -ne 0) { throw "Rust build failed (exit $LASTEXITCODE)." }
    } finally {
        Pop-Location
    }
}

$exe = Join-Path $desktop 'target\release\SyncStage3D.exe'
$license = Join-Path $repo 'LICENSE'
foreach ($inputFile in @($exe, (Join-Path $webDist 'index.html'), $license)) {
    if (-not (Test-Path -LiteralPath $inputFile -PathType Leaf)) {
        throw "Missing packaging input: $inputFile"
    }
}
$repoBin = Join-Path $repo 'bin'
$releaseBin = Join-Path $data 'desktop-release\bin'
$livekit = Find-Prebuilt 'livekit-server.exe' @($repoBin, $releaseBin)
if (-not $SlimOnDemandYtDlp) {
    $ytdlp = Find-Prebuilt 'yt-dlp.exe' @($releaseBin, $repoBin)
}
$sounds = @()
foreach ($source in @('electron\assets\builtin-sounds', 'server\assets\builtin-sounds')) {
    $directory = Join-Path $repo $source
    if (Test-Path -LiteralPath $directory -PathType Container) {
        $sounds = @(Get-ChildItem -LiteralPath $directory -Force -File |
            Where-Object { $_.Extension -eq '.mp3' })
        if ($sounds.Count -eq 22) { break }
    }
}
if ($sounds.Count -ne 22) {
    throw 'Neither builtin-sounds source contains exactly 22 MP3 files.'
}

if (-not ('SyncStagePackage.NativeFileSize' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;

namespace SyncStagePackage {
    public static class NativeFileSize {
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
        private static extern uint GetCompressedFileSizeW(string path, out uint high);

        [DllImport("kernel32.dll")]
        private static extern void SetLastError(uint error);

        public static long GetCompressedBytes(string path) {
            SetLastError(0);
            uint high;
            uint low = GetCompressedFileSizeW(path, out high);
            int error = Marshal.GetLastWin32Error();
            if (low == uint.MaxValue && error != 0) {
                throw new Win32Exception(error, "GetCompressedFileSizeW failed for " + path);
            }
            return ((long)high << 32) | low;
        }
    }
}
'@
}

$outParent = [IO.Path]::GetDirectoryName($OutDir)
$zipParent = [IO.Path]::GetDirectoryName($ZipPath)
$stage = Join-Path $outParent ('.syncstage-package-' + [guid]::NewGuid().ToString('N'))
$pendingZip = Join-Path $zipParent ('.syncstage-package-' + [guid]::NewGuid().ToString('N') + '.zip')
$bundle = Join-Path $stage $bundleName
$previousBundle = Join-Path $stage 'previous'
$keepStage = $false
try {
    $resources = Join-Path $bundle 'resources'
    $bin = Join-Path $resources 'bin'
    $soundDir = Join-Path $resources 'assets\builtin-sounds'
    [void][IO.Directory]::CreateDirectory($bin)
    [void][IO.Directory]::CreateDirectory($soundDir)
    Copy-Item -LiteralPath $exe, $license -Destination $bundle
    Copy-Item -LiteralPath $livekit -Destination $bin
    & (Join-Path $PSScriptRoot 'copy-video-engines.ps1') -Bin $bin -RtxDirectory '' -GamingDirectory $GamingDirectory
    if ($CodecDirectory) {
        $decoderDir = Join-Path $bin 'codec'
        $pin = Get-Content -LiteralPath (Join-Path $repo 'desktop\codec\codec-lock.json') -Raw | ConvertFrom-Json
        [void][IO.Directory]::CreateDirectory($decoderDir)
        foreach ($file in @('SyncStageDecode.exe','avcodec-63.dll','avutil-61.dll','COPYING.LGPLv2.1.txt','FFmpeg.txt','build-codec-libs.sh')) {
            $src = Join-Path $CodecDirectory $file
            $digest = (Get-FileHash -LiteralPath $src -Algorithm SHA256).Hash
            if ($digest -ne $pin.files.$file -and
                !($file -eq 'SyncStageDecode.exe' -and $digest -eq $pin.bundledWorkerSha256)) {
                throw "Decoder component differs from codec-lock.json: $file"
            }
            Copy-Item -LiteralPath $src -Destination $decoderDir
        }
    }
    if (-not $SlimOnDemandYtDlp) {
        Copy-Item -LiteralPath $ytdlp -Destination $bin
    }
    Copy-Item -LiteralPath $sounds.FullName -Destination $soundDir
    $null = Get-PackageItems $webDist
    Copy-Item -LiteralPath $webDist -Destination (Join-Path $resources 'web-dist') -Recurse -Force

    $items = @(Get-PackageItems $bundle)
    foreach ($entry in $items) { if (-not $entry.PSIsContainer) { Assert-ClientArtifact $entry } }
    $expectedWebDist = Join-Path $resources 'web-dist'
    foreach ($item in $items) {
        if ($item.Name -match '(?i)(\.pdb|\.map|\.d\.ts)$|^(node_modules|app\.asar)$') {
            throw "Forbidden packaging artifact: $($item.FullName)"
        }
        if ($item.Name -eq 'web-dist' -and $item.FullName -ne $expectedWebDist) {
            throw "Duplicate web-dist: $($item.FullName)"
        }
    }
    $requiredFiles = @(
        'SyncStage3D.exe', 'LICENSE', 'resources\web-dist\index.html',
        'resources\bin\livekit-server.exe'
    )
    if (-not $SlimOnDemandYtDlp) {
        $requiredFiles += 'resources\bin\yt-dlp.exe'
    }
    foreach ($required in $requiredFiles) {
        if (-not (Test-Path -LiteralPath (Join-Path $bundle $required) -PathType Leaf)) {
            throw "Required package file missing: $required"
        }
    }
    $packedSounds = @(Get-ChildItem -LiteralPath $soundDir -Force)
    if ($packedSounds.Count -ne 22 -or
        @($packedSounds | Where-Object { $_.PSIsContainer -or $_.Extension -ne '.mp3' }).Count) {
        throw 'Expected exactly 22 MP3 files in resources/assets/builtin-sounds.'
    }

    $files = @($items | Where-Object { -not $_.PSIsContainer })
    [long]$logicalBytes = ($files | Measure-Object -Property Length -Sum).Sum
    Write-Host ("Unpacked files: {0}" -f $files.Count)
    Write-Host ("Logical size: {0} ({1:F2}% of Phase 0)" -f (Format-Size $logicalBytes), (100 * $logicalBytes / $baselineBytes))
    if ($logicalBytes -gt $MaxUnpackedBytes) {
        throw "Unpacked logical size exceeds the budget of $(Format-Size $MaxUnpackedBytes)."
    }
    $diskBytes = Measure-SizeOnDisk $files
    Write-Host "NTFS size on disk (4 KB clusters): $(Format-Size $diskBytes)"

    [void][IO.Directory]::CreateDirectory($zipParent)
    [AppContext]::SetSwitch('Switch.System.IO.Compression.ZipFile.UseBackslash', $false)
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [IO.Compression.ZipFile]::CreateFromDirectory(
        $bundle, $pendingZip, [IO.Compression.CompressionLevel]::Optimal, $true
    )

    $webVersion = (Get-Content -Raw -LiteralPath (Join-Path $repo 'web/package.json') | ConvertFrom-Json).version
    $nativeVersion = [regex]::Match((Get-Content -Raw -LiteralPath (Join-Path $desktop 'Cargo.toml')), '(?m)^version\s*=\s*"([^"]+)"').Groups[1].Value
    if (-not $nativeVersion -or $nativeVersion -cne $webVersion) {throw 'Player and Web source versions differ.'}
    $null = Get-ClientArchiveEntries $pendingZip 'SyncStage3D/' $webVersion $MaxUnpackedBytes

    if (Test-Path -LiteralPath $OutDir) {
        Assert-OutputPath $OutDir
        $null = Get-PackageItems $OutDir
        [IO.Directory]::Move($OutDir, $previousBundle)
    }
    $publishedBundle = $false
    try {
        [IO.Directory]::Move($bundle, $OutDir)
        $publishedBundle = $true
        if ([IO.File]::Exists($ZipPath)) {
            [IO.File]::Replace($pendingZip, $ZipPath, [NullString]::Value)
        } else {
            [IO.File]::Move($pendingZip, $ZipPath)
        }
    } catch {
        try {
            if ($publishedBundle) { [IO.Directory]::Move($OutDir, $bundle) }
            if ([IO.Directory]::Exists($previousBundle)) { [IO.Directory]::Move($previousBundle, $OutDir) }
        } catch {
            $keepStage = $true
            Write-Warning "Could not restore the unpacked output. Staging files are in $stage."
            throw
        }
        throw
    }
    $zipBytes = (Get-Item -LiteralPath $ZipPath).Length
    Write-Host ("Portable ZIP: {0} vs Phase 0 {1} ({2:F2}% of original)" -f
        (Format-Size $zipBytes), (Format-Size $baselineZipBytes), (100 * $zipBytes / $baselineZipBytes))
    Write-Host "Unpacked: $OutDir"
    Write-Host "ZIP: $ZipPath"

    if ($ApplyLzx) {
        & compact.exe /c "/s:$OutDir" /exe:lzx
        if ($LASTEXITCODE -ne 0) { throw "LZX compression failed (exit $LASTEXITCODE)." }
        $compressedFiles = @(Get-PackageItems $OutDir | Where-Object { -not $_.PSIsContainer })
        $compressedBytes = Measure-SizeOnDisk $compressedFiles
        Write-Host "NTFS size on disk before LZX: $(Format-Size $diskBytes)"
        Write-Host "NTFS size on disk after LZX: $(Format-Size $compressedBytes)"
    }
} finally {
    if (-not $keepStage -and (Test-Path -LiteralPath $stage -PathType Container)) {
        Assert-OutputPath $stage
        Remove-Item -LiteralPath $stage -Recurse -Force
    }
    if ([IO.File]::Exists($pendingZip)) {
        Remove-Item -LiteralPath $pendingZip -Force
    }
}
