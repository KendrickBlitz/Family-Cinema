# User-local settings only. Do not execute or dot-source the configuration file.
function Get-SyncStageWorkstation {
    if (-not $env:APPDATA) { return @{} }
    $path = Join-Path $env:APPDATA 'SyncStage3D-Release\workstation.json'
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { return @{} }
    try {
        $config = [IO.File]::ReadAllText($path) | ConvertFrom-Json -ErrorAction Stop
        if ($config -isnot [pscustomobject]) { throw 'Invalid object' }
        $settings = @{}
        foreach ($name in 'SshTarget','RemoteDir','CargoHome','RustupHome') {
            $field = $config.PSObject.Properties[$name]
            if ($field) {
                if ($field.Value -isnot [string]) { throw 'Expected a string' }
                $settings[$name] = $field.Value
            }
        }
        return $settings
    } catch {
        throw 'Invalid SyncStage3D-Release\workstation.json. Check the local settings.'
    }
}

function Initialize-SyncStageRust {
    $settings = Get-SyncStageWorkstation
    if (-not $env:RUSTUP_HOME -and $settings.RustupHome) { $env:RUSTUP_HOME = $settings.RustupHome }
    if (-not $env:CARGO_HOME -and $settings.CargoHome) { $env:CARGO_HOME = $settings.CargoHome }
    if ($env:CARGO_HOME) {
        $bin = Join-Path $env:CARGO_HOME 'bin'
        if ((Test-Path -LiteralPath (Join-Path $bin 'cargo.exe') -PathType Leaf) -and
            ($env:PATH -split ';')[0] -ne $bin) { $env:PATH = "$bin;$env:PATH" }
    }
}

# Only a workstation explicitly enrolled in private backups runs this check.
function Invoke-SyncStageReleaseBackup([string]$Target, [string]$UpdatesDirectory) {
    if (-not $env:APPDATA) { return }
    $policy = Join-Path $env:APPDATA 'SyncStage3D-Release\backup-policy.json'
    if (-not (Test-Path -LiteralPath $policy -PathType Leaf)) { return }
    $config = Get-Content -Raw -LiteralPath $policy | ConvertFrom-Json -ErrorAction Stop
    if ($config.target -cne $Target -or $config.updatesDirectory -cne $UpdatesDirectory) {
        throw 'Release target differs from enrolled backup source. Verify workstation settings.'
    }
    if ($config.root -notmatch '^[A-Za-z]:\\SyncStage-Backups$') { throw 'Invalid backup location' }
    $runner = Join-Path $config.root 'ops\run.ps1'
    if ((Get-FileHash -LiteralPath $runner -ErrorAction Stop).Hash -ne $config.runnerHash) {
        throw 'Verify the private backup runner before publishing.'
    }
    & pwsh.exe -NoProfile -NonInteractive -File $runner release
    if ($LASTEXITCODE -ne 0) { throw 'Pre-release snapshot or recovery check failed. No upload attempted.' }
}
