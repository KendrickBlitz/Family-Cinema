@echo off
chcp 65001 >nul
title SyncStage 3D - 一键启动本地放映厅服务器
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start-portable-win.ps1"
if errorlevel 1 (
    echo.
    echo 启动过程中出现错误，按任意键关闭窗口...
    pause >nul
)
