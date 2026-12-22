@echo off
setlocal
rem Input: extracted Microsoft.WindowsAppSDK.AI and Foundation NuGet folders; output: isolated worker.
if "%~3"=="" exit /b 1
set "ai=%~f1"
set "foundation=%~f2"
set "out=%~f3"
if not exist "%out%" mkdir "%out%"
pushd "%out%" || exit /b 2
cppwinrt -in "%ai%\metadata" -ref sdk -ref "%foundation%\metadata" -out projection -include Microsoft.Windows.AI Microsoft.Graphics.Imaging || exit /b 3
cl /nologo /std:c++20 /O2 /EHsc /MT /Iprojection "%~dp0worker.cpp" windowsapp.lib /Fe:SyncStageGamingSR.exe /link /MANIFEST:EMBED /MANIFESTINPUT:"%~dp0worker.manifest" || exit /b 4
for %%f in (Microsoft.Graphics.Imaging.dll Microsoft.Windows.AI.Video.dll PerceptiveStreaming.dll NPUDetect.dll) do copy /Y "%ai%\runtimes-framework\win-x64\native\%%f" . >nul || exit /b 5
copy /Y "%ai%\runtimes-framework\win-x64\native\streaming_asset_*.bin" . >nul || exit /b 6
copy /Y "%ai%\license.txt" Microsoft.WindowsAppSDK.AI.License.txt >nul || exit /b 7
popd
