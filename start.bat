@echo off
chcp 65001 >nul
cd /d "%~dp0"

where node >nul 2>nul
if %errorlevel% neq 0 (
    echo [錯誤] 找不到 Node.js，請先安裝 Node.js 18 以上版本：https://nodejs.org/
    pause
    exit /b 1
)

if not exist ".env" (
    if exist ".env.example" (
        copy ".env.example" ".env" >nul
        echo [提示] 已自動建立 .env，請先用記事本打開 .env 填入你的 OPENAI_API_KEY 後再重新執行。
        notepad ".env"
        exit /b 0
    )
)

echo 正在啟動 Polyglot Scene...
start "" "http://localhost:3000"
node server.js
pause
