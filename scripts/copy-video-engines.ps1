[CmdletBinding()]
param([Parameter(Mandatory)][string]$Bin,[string]$RtxDirectory,[string]$GamingDirectory)
$ErrorActionPreference='Stop'
# Only stage explicit runtime files. Never include development libraries or models from another SDK.
function Copy-VideoEngine([string]$Source,[string]$Folder,[string]$MainDll,[string]$Publisher,[string[]]$Files) {
    $dst=Join-Path $Bin $Folder
    New-Item -ItemType Directory -Path $dst -Force | Out-Null
    $inventory=[ordered]@{}
    foreach($file in $Files) {
        $component=Join-Path $Source $file
        if($file.EndsWith('.dll')){
            $sig=Get-AuthenticodeSignature -LiteralPath $component
            if($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch $Publisher){
                throw "Invalid video component signature: $file ($($sig.Status))"
            }
        }
        $hash=(Get-FileHash -LiteralPath $component -Algorithm SHA256).Hash
        Copy-Item -LiteralPath $component -Destination $dst
        if((Get-FileHash -LiteralPath (Join-Path $dst $file) -Algorithm SHA256).Hash -ne $hash){throw "Staging failed for $file"}
        $inventory[$file]=$hash
    }
    $version=(Get-Item -LiteralPath (Join-Path $dst $MainDll)).VersionInfo.FileVersion -replace ',\s*','.'
    $meta=[ordered]@{version=$version;files=$inventory}
    [IO.File]::WriteAllText((Join-Path $dst 'component.json'),($meta|ConvertTo-Json),[Text.UTF8Encoding]::new($false))
}
if ($RtxDirectory) {
    Copy-VideoEngine $RtxDirectory 'rtx' 'nvngx_vsr.dll' 'CN=NVIDIA Corporation,' @(
        'SyncStageVsr.exe','nvngx_vsr.dll','NVIDIA_RTX_Video_SDK_License.pdf')
}
if ($GamingDirectory) {
    $assets=@(Get-ChildItem -LiteralPath $GamingDirectory -File -Filter 'streaming_asset_*.bin' | ForEach-Object Name)
    if(-not $assets.Count){throw 'Missing Windows App SDK streaming assets'}
    Copy-VideoEngine $GamingDirectory 'gaming' 'Microsoft.Windows.AI.Video.dll' 'CN=Microsoft Corporation,' (@(
        'SyncStageGamingSR.exe','Microsoft.Windows.AI.Video.dll','Microsoft.Graphics.Imaging.dll',
        'PerceptiveStreaming.dll','NPUDetect.dll','Microsoft.WindowsAppSDK.AI.License.txt') + $assets)
}
