# Run after build-codec-libs.sh from the same x64 developer prompt.
param([string]$Root = 'data/codec38')
$ErrorActionPreference='Stop'
$Root=(Resolve-Path -LiteralPath $Root).Path
$out=Join-Path $Root 'codec'
New-Item -ItemType Directory -Force -Path $out | Out-Null
$source=Join-Path $PSScriptRoot '..\desktop\codec\decode.cpp'
& cl.exe /nologo /utf-8 /Brepro /O2 /MT /EHsc /std:c++17 /I "$Root\libs\include" $source "/Fo:$Root\decode.obj" "/Fe:$out\SyncStageDecode.exe" /link /Brepro "/LIBPATH:$Root\libs\bin" avcodec.lib avutil.lib
if ($LASTEXITCODE) {throw 'Decoder worker build failed.'}
foreach ($name in @('avcodec-63.dll','avutil-61.dll')) {
    Copy-Item -LiteralPath "$Root\libs\bin\$name" -Destination $out
}
Copy-Item -LiteralPath "$Root\ffmpeg-9.1\COPYING.LGPLv2.1" -Destination "$out\COPYING.LGPLv2.1.txt"
Copy-Item -LiteralPath "$PSScriptRoot\build-codec-libs.sh" -Destination $out
@'
SyncStage uses FFmpeg 9.1 (libavcodec, libavutil) under LGPL 2.1 or later.
Copyright the FFmpeg developers. https://ffmpeg.org/
The shared libraries are replaceable. See COPYING.LGPLv2.1.txt.
Corresponding source archive supplied separately alongside the preview:
ffmpeg-9.1.tar.xz, SHA256 1a4d394ae63d190a526cd052eb4415c156b5c5e2df37efab41a7de0b8fde2433
Upstream https://ffmpeg.org/releases/ffmpeg-9.1.tar.xz
See build-codec-libs.sh for configuration and localized MSVC detection.
No changes to the codec sources.
'@ | Set-Content -LiteralPath "$out\FFmpeg.txt" -Encoding ASCII
