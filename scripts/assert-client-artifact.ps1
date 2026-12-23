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
