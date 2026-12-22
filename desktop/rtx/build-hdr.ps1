# Local development only. Run in an x64 VS developer shell. Use a separate
# resources/bin/rtx-hdr folder, never overwrite the downloaded RTX VSR pack.
param([Parameter(Mandatory)][string]$Sdk,[Parameter(Mandatory)][string]$Out)
$ErrorActionPreference = 'Stop'
$sdkPath = (Resolve-Path -LiteralPath $Sdk).Path
$dll = Join-Path $sdkPath 'bin\Windows\x64\rel\nvngx_truehdr.dll'
if ((Get-AuthenticodeSignature -LiteralPath $dll).Status -ne 'Valid' -or
    (Get-FileHash -LiteralPath $dll).Hash -ne '9A80575F247190C05FE80EAC0C4BAA1D0D4D932348F26808310B5EC4BF9EEB4B') {
    throw 'Unknown TrueHDR runtime'
}
$dest = [IO.Directory]::CreateDirectory($Out).FullName
Push-Location -LiteralPath $dest
try {
    $obj = Join-Path ([IO.Path]::GetTempPath()) ("truehdr-" + [guid]::NewGuid() + ".obj")
    & cl.exe /nologo /std:c++17 /O2 /MT /EHsc /W3 "/I$sdkPath\include" "$PSScriptRoot\truehdr.cpp" "$sdkPath\lib\Windows\x64\nvsdk_ngx_s.lib" dxgi.lib d3d11.lib user32.lib advapi32.lib shell32.lib ole32.lib "/Fo$obj" /Fe:SyncStageTrueHdr.exe /link /DYNAMICBASE /NXCOMPAT /NOIMPLIB
    if ($LASTEXITCODE) { throw "Compilation failed ($LASTEXITCODE)" }
    Copy-Item -LiteralPath $dll, "$sdkPath\NVIDIA_RTX_Video_SDK_License.pdf" -Destination $dest
    & .\SyncStageTrueHdr.exe --self-test
    if ($LASTEXITCODE) { throw "TrueHDR self-test failed ($LASTEXITCODE)" }
    $files = @{}
    foreach ($name in 'SyncStageTrueHdr.exe','nvngx_truehdr.dll','NVIDIA_RTX_Video_SDK_License.pdf') {
        $files[$name] = (Get-FileHash -LiteralPath (Join-Path $dest $name)).Hash
    }
    @{version='1.0-local';files=$files} | ConvertTo-Json | Set-Content -LiteralPath .\component.json -Encoding ascii
} finally {
    if ($obj -and (Test-Path -LiteralPath $obj)) { Remove-Item -LiteralPath $obj }
    Pop-Location
}
