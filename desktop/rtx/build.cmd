@echo off
setlocal
if "%~2"=="" exit /b 1
set "sdk=%~f1"
set "out=%~f2"
if not exist "%sdk%\include\nvsdk_ngx_helpers_vsr.h" exit /b 2
if not exist "%out%" mkdir "%out%"
pushd "%out%" || exit /b 3
cl.exe /nologo /std:c++17 /O2 /MT /EHsc /W3 /I"%sdk%\include" "%~dp0worker.cpp" "%sdk%\lib\Windows\x64\nvsdk_ngx_s.lib" dxgi.lib d3d11.lib user32.lib advapi32.lib shell32.lib ole32.lib /Fe:SyncStageVsr.exe /link /DYNAMICBASE /NXCOMPAT
if errorlevel 1 exit /b 4
copy /Y "%sdk%\bin\Windows\x64\rel\nvngx_vsr.dll" . >nul || exit /b 5
copy /Y "%sdk%\NVIDIA_RTX_Video_SDK_License.pdf" . >nul || exit /b 6
popd
