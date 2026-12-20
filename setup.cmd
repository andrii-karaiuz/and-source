@echo off
setlocal
cd /d "%~dp0" || exit /b 1
if exist ".venv\Scripts\python.exe" goto install
py -3.13 -c "import struct; assert struct.calcsize('P')==8" >nul 2>&1
if not errorlevel 1 (
    py -3.13 -m venv .venv || exit /b 1
    goto install
)
python -c "import sys,struct; assert sys.version_info[:2]==(3,13) and struct.calcsize('P')==8" >nul 2>&1
if errorlevel 1 (
    echo Install Python 3.13 x64 with Add to PATH and restart VS Code.
    exit /b 1
)
python -m venv .venv || exit /b 1
:install
".venv\Scripts\python.exe" bootstrap.py
exit /b %errorlevel%
