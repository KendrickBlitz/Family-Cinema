[CmdletBinding()]
param([Parameter(Mandatory)][string]$PatchZip)
# Mutate only a disposable copy of a known-good local rehearsal patch.
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'assert-client-artifact.ps1')
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
$source = (Resolve-Path -LiteralPath $PatchZip).Path
$version = (Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot '../web/package.json') | ConvertFrom-Json).version
$null = Get-ClientArchiveEntries $source '' $version

function Assert-RejectedCopy([string]$Name, [string]$Reason, [scriptblock]$Change) {
    $copy = [IO.Path]::GetTempFileName()
    try {
        [IO.File]::Copy($source, $copy, $true)
        $archive = [IO.Compression.ZipFile]::Open($copy, [IO.Compression.ZipArchiveMode]::Update)
        try {
            $stamp = $archive.GetEntry('resources/web-dist/player-build.json')
            $asset = $archive.Entries | Where-Object { $_.FullName -like 'resources/web-dist/assets/*.css' } | Select-Object -First 1
            if (-not $stamp -or -not $asset) { throw 'Missing test inputs' }
            & $Change $stamp $asset
        } finally { $archive.Dispose() }
        try { $null = Get-ClientArchiveEntries $copy '' $version }
        catch {
            if ($_.Exception.Message -notlike "$Reason*") { throw }
            Write-Output "Rejected $Name"
            return
        }
        throw "Unexpected acceptance of $Name"
    } finally { [IO.File]::Delete($copy) }
}
Assert-RejectedCopy 'old Web build without manifest' 'Missing or stale' {
    param($stamp,$asset)
    $stamp.Delete()
}
Assert-RejectedCopy 'wrong Web version' 'Missing or stale' {
    param($stamp,$asset)
    $stream = $stamp.Open()
    try {
        $reader = [IO.StreamReader]::new($stream)
        $manifest = $reader.ReadToEnd() | ConvertFrom-Json
        $manifest.version = '0.0.0'
        $bytes = [Text.Encoding]::UTF8.GetBytes(($manifest | ConvertTo-Json -Compress))
        $stream.SetLength(0)
        $stream.Position = 0
        $stream.Write($bytes,0,$bytes.Length)
    } finally { $stream.Dispose() }
}
Assert-RejectedCopy 'missing stylesheet' 'Wrong Web asset count' {
    param($stamp,$asset)
    $asset.Delete()
}
Assert-RejectedCopy 'mixed assets with same version' 'Web asset differs' {
    param($stamp,$asset)
    $stream = $asset.Open()
    try { $stream.Position = $stream.Length; $stream.WriteByte(32) } finally { $stream.Dispose() }
}
