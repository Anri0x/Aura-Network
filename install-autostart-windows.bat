@echo off
setlocal enabledelayedexpansion
set "APP_DIR=%~dp0"
set "STARTUP_DIR=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
set "VBS_PATH=%STARTUP_DIR%\Aura-Autostart.vbs"

if /i "%1"=="uninstall" (
  if exist "%VBS_PATH%" (
    del /q "%VBS_PATH%"
    echo [Aura] Removed Windows startup launcher.
  ) else (
    echo [Aura] No Windows startup launcher found.
  )
  exit /b 0
)

if not exist "%APP_DIR%start-windows.bat" (
  echo [ERROR] start-windows.bat not found in "%APP_DIR%"
  exit /b 1
)

> "%VBS_PATH%" echo Set WshShell = CreateObject("WScript.Shell")
>> "%VBS_PATH%" echo WshShell.CurrentDirectory = "%APP_DIR%"
>> "%VBS_PATH%" echo WshShell.Run """%APP_DIR%start-windows.bat""", 0, False

echo [Aura] Autostart enabled on Windows login (no admin required).
echo        Launcher: %VBS_PATH%
echo        Disable:  install-autostart-windows.bat uninstall
pause
