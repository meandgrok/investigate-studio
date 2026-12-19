@echo off
REM Investigate Studio (smh.kd1) - standalone browser window
cd /d "%~dp0"
python run-standalone.py %*
if errorlevel 1 pause
