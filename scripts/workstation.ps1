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
