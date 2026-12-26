@echo off
setlocal enabledelayedexpansion
title Aura

echo ========================================================
echo   Aura (Voice AI Companion + Full 8-Tool Network Suite)
echo ========================================================

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js 20+ is required. Install from https://nodejs.org
  pause
  exit /b 1
)

where python >nul 2>nul
if errorlevel 1 (
  where py >nul 2>nul
  if errorlevel 1 (
    echo [WARN] Python 3.10+ not found. Aura Python engine needs Python 3.
  )
)

if not exist "node_modules" (
  echo [1/3] Installing Node dependencies...
  call npm install
  if errorlevel 1 exit /b 1
)

if not exist "dist\index.html" (
  echo [2/3] Building production frontend...
  call npm run build
  if errorlevel 1 exit /b 1
)

if /i "%1"=="--with-llm" (
  where ollama >nul 2>nul
  if errorlevel 1 (
    echo [LLM] Ollama not found. Install from https://ollama.com then re-run with --with-llm
  ) else (
    echo [LLM] Pulling local Ollama model llama3.2...
    ollama pull llama3.2
  )
)

if not exist ".env" (
  if exist ".env.example" copy .env.example .env >nul
)

set PORT=8000
set NODE_ENV=production
echo [3/3] Starting Aura on http://127.0.0.1:%PORT%
echo       (Aura Python engine starts automatically on 127.0.0.1:3456)
start "" "http://127.0.0.1:%PORT%"
npx tsx server.ts
pause
