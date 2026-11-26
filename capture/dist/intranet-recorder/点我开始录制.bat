@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0_internal\launch.ps1"
if errorlevel 1 (
  echo.
  echo ============================================================
  echo   Startup failed. Please screenshot this window for IT help.
  echo ============================================================
  pause
)
endlocal
