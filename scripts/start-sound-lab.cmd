@echo off
node "%~dp0room-lab.mjs" --sounds
if errorlevel 1 pause
