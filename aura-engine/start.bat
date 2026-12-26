@echo off
title Wi-Fi Monitor (Local)
where python >nul 2>nul
if errorlevel 1 (
  echo Python 3.10+ was not found on PATH. Please install Python 3.10+.
  pause
  exit /b 1
)
echo Starting Wi-Fi Monitor on http://127.0.0.1:3456 ...
start "" http://127.0.0.1:3456
python server.py
