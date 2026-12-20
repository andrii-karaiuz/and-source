@echo off
setlocal
cd /d "%~dp0" || exit /b 1
call setup.cmd
if errorlevel 1 (
    echo Installation failed. Check the messages above and retry.
    pause
    exit /b 1
)
".venv\Scripts\python.exe" run.py %*
exit /b %errorlevel%
