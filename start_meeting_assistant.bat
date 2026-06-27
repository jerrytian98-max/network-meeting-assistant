@echo off
cd /d "%~dp0"
echo Starting Network Meeting Assistant...
if not exist node_modules (
    echo Installing dependencies...
    call npm install
)
echo Launching application...
npm run dev
pause
