# Apply the same checks before creating public installers and update patches.
function Assert-ClientArtifact([System.IO.FileInfo]$File) {
    if ($File.Name -match '^(?:recipients\.txt|pilot-ops\.mjs|accountPilot\.(?:js|ts)|compose\.pilot\.yaml|Caddyfile\.pilot\.inc|host-device-pilot-.*|cinema-account.*\.dat)$') {
        throw "Account pilot or private session file in client payload: $($File.Name)"
    }
    $privateName = '^(?:manage-room-devices(?:\..*)?|workstation\.json|room-lab\.env|host-device(?:-test)?\..*|grants\.sqlite.*|\.env(?:\..*)?|id_(?:rsa|ed25519|ecdsa)|.*\.(?:pem|ppk|pfx|key|sqlite3?|py|pyc))$'
    if ($File.Name -match $privateName -or $File.Name -match '^(?:mail-admin\.bin|active\.bin|SyncStageAdmin\..*|probe\.cjs|mail_runner\.mjs|MailEntry\.cs|MailPanel\.jsx|mail-(?:flow|probe)\.(?:ps1|mjs))$') {
        throw "Private file in client payload: $($File.Name)"
    }
    # Web assets can contain copied scripts or environment values after bundling.
    if ($File.Extension -match '^\.(?:m?js|cjs|json|html?|txt|css|cmd|bat|ps1|map|yaml|yml|sh)$') {
        $text = [IO.File]::ReadAllText($File.FullName)
        if ($text -cmatch 'SYNCSTAGE_ADMIN_SSH|manage-room-devices\.(?:py|cmd)|docker exec cinema-lab|/app/dist/deviceAccess\.js|-----BEGIN (?:OPENSSH |RSA |EC |ENCRYPTED )?PRIVATE KEY-----|(?<![a-zA-Z0-9_-])SS-[a-zA-Z0-9_-]{22}(?![a-zA-Z0-9_-])') {
            throw "Private administration data in client payload: $($File.Name)"
        }
    }
}

# Validate the ZIP that will actually be promoted, including reuse of a staged candidate.
function Get-ClientArchiveEntries([string]$Path,[string]$Prefix,[string]$ExpectedVersion,[long]$MaxBytes=105818059) {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $webRoot='resources/web-dist/'
    $stamp=$null
    $zip=[IO.Compression.ZipFile]::OpenRead((Resolve-Path -LiteralPath $Path).Path)
    $temp=Join-Path ([IO.Path]::GetTempPath()) ('syncstage-package-'+[guid]::NewGuid().ToString('N'))
    [void][IO.Directory]::CreateDirectory($temp)
    $items=@{}
    $modulePath=''
    $versioned=@{}
    $total=0L
    try {
        foreach($entry in $zip.Entries) {
            $name=$entry.FullName.Replace('\','/')
            if (-not $name.StartsWith($Prefix,[StringComparison]::Ordinal)) {throw 'Wrong ZIP root'}
            $name=$name.Substring($Prefix.Length)
            if ($name -match '(^|/)\.{1,2}(/|$)|^/|[:*?"<>|]|[. ](/|$)|//') {throw 'Invalid ZIP path'}
            if ($name.EndsWith('/') -or -not $name) {continue}
            if ($name -match '(^|/)(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|/|$)') {throw 'Reserved file name'}
            if ($items.ContainsKey($name)) {throw 'Duplicate file name'}
            if ($name -match '(^|/)(private-admin|tests?|node_modules|\.git)(/|$)|\.(log|map|pem|pdb|sqlite|bak|tmp|dat|updates)$') {throw 'Unapproved payload type'}
            if (-not $Prefix -and $name -cne 'SyncStage3D.exe' -and -not $name.StartsWith('resources/web-dist/')) {throw 'Unexpected patch component'}
            $total+=$entry.Length
            if ($total -gt $MaxBytes) {throw 'Size budget exceeded'}
            # Inspect a flat, disposable copy. Never create paths supplied by the archive.
            $file=Join-Path $temp ([IO.Path]::GetFileName($name))
            [IO.Compression.ZipFileExtensions]::ExtractToFile($entry,$file)
            try {
                $info=Get-Item -LiteralPath $file
                Assert-ClientArtifact $info
                if ($name -ceq 'SyncStage3D.exe' -and $info.VersionInfo.FileVersion -cne $ExpectedVersion) {throw 'Wrong player version'}
                if ($name -ceq 'resources/web-dist/player-build.json') {
                    $stamp=[IO.File]::ReadAllText($file) | ConvertFrom-Json
                }
                if ($info.Extension -in '.html','.js','.mjs') {
                    $text=[IO.File]::ReadAllText($file)
                    if ($name -ceq 'resources/web-dist/index.html') {
                        $module=[regex]::Match($text,'<script\b[^>]*\bsrc="\./(assets/[^"/]+\.js)"')
                        if (-not $module.Success) {throw 'Missing packaged UI entry point'}
                        $modulePath='resources/web-dist/'+$module.Groups[1].Value
                    }
                    # Cheap stale-build check. The runtime still compares actual versions.
                    if ($info.Extension -eq '.js' -and $text.Contains('"'+$ExpectedVersion+'"')) {$versioned[$name]=$true}
                    if ($text -match 'window\.(aimRotate|crowd|bench|fakeSources)|motion-lab|one@example\.test|http://127\.0\.0\.1:3407/qa') {throw 'Test fixture included'}
                }
                $items[$name]=(Get-FileHash -LiteralPath $file).Hash
            } finally { [IO.File]::Delete($file) }
        }
    } finally { $zip.Dispose();[IO.Directory]::Delete($temp) }
    foreach($n in 'SyncStage3D.exe','resources/web-dist/index.html') {
        if (-not $items.ContainsKey($n)) {throw "Missing $n"}
    }
    if (-not $versioned.ContainsKey($modulePath)) {throw 'Check the bundled UI version against the native version'}
    if (-not $stamp -or $stamp.version -cne $ExpectedVersion -or -not $stamp.files) {
        throw 'Missing or stale player-build.json. Rebuild the Web UI before packaging.'
    }
    $assets=@($stamp.files.PSObject.Properties)
    $actual=@($items.Keys | Where-Object { $_.StartsWith($webRoot,[StringComparison]::Ordinal) })
    if ($actual.Count -ne ($assets.Count+1)) {throw 'Wrong Web asset count. Rebuild from a clean output directory.'}
    foreach ($asset in $assets) {
        $pathInZip=$webRoot+$asset.Name
        if ($pathInZip -cnotin $actual -or $asset.Value -notmatch '^[0-9a-f]{64}$' -or $items[$pathInZip] -ne $asset.Value) {
            throw "Web asset differs from this build: $($asset.Name)"
        }
    }
    return $items
}
