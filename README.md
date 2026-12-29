# Polyglot Scene

**多語擬真實景對話與語音教材生成工坊**（不需安裝 npm 套件）。

結合 OpenAI 對話模型、超擬真實景攝影生圖（WebP 壓縮）與男女聲自然語音合成（TTS 本機快取），讓你在本機快速建立、管理並反覆練習屬於自己的外語實景對話教材庫。

---

## 核心功能

* **擬真情境對話＋實景生圖**：自動生成自然道地的分級對話、讀音／羅馬拼音、中文翻譯、重點單字與文化小提醒，並搭配超擬真實景攝影（直接輸出 WebP 格式，單張僅約 130～200 KB）。
* **日語預設女聲 Harema、男聲 Shida**，可切換角色或手選其他音色。單句和連播只用本機錄音。需要新錄音時，按「補配本句」或「補配全篇缺音」確認費用。詳見[配音操作與驗證](VOICE.md)。
* **全篇對話連播＋自動捲動**：播放時頂部標題與左側情境照固定不動，右側對話區自動平滑捲動至正在朗讀的句子。
* **本機教材庫與多圖比較**：所有教材自動存於 `data/lessons/`，支援關鍵字搜尋、程度篩選、收藏、多版本圖片縮圖切換與 Markdown 匯出。
* **批次建庫工具**：自動規劃不重複的生活情境主題，批次生成大量分級教材並即時存檔，可隨時安全暫停。
* **字體即時縮放**：右上角內建 `A- / A+` 縮放控制（自動記憶偏好）。

---

## 地端獨立啟動方法（不需要 Antigravity / AGY）

本專案是完全獨立的本機網頁應用，**不需要安裝或開啟 Antigravity（AGY）**，只要電腦有安裝 **Node.js** 即可直接運行，且**完全不需要執行 `npm install`**。

### 1. 環境需求

* **Node.js 18 以上**（建議安裝官方 LTS 版本：[https://nodejs.org/](https://nodejs.org/)）
* 播放已存錄音可離線使用。生成新內容須有有效的 **OpenAI API Key**，日語預設音色另需 GPT-Live 使用權限。
* 播放舊 MP3 或手選傳統語音生成時，伺服器須能執行本機 FFmpeg 驗證音訊。Live 與已驗證的 WAV 快取可直接以 Node.js 處理。

可開啟終端機輸入以下指令確認 Node.js 已安裝：

```powershell
node -v
```

### 2. 設定 API Key（`.env`）

在專案根目錄建立 `.env` 檔案（或直接複製 `.env.example` 改名為 `.env`），填入你的 OpenAI API Key：

```env
OPENAI_API_KEY=sk-proj-你的金鑰
PORT=3000
```

> ⚠️ **資安提醒**：`.env` 已列入 `.gitignore`，請絕對不要將含有 API Key 的 `.env` 上傳至公開或私人的 GitHub 儲存庫。

### 3. 啟動本機伺服器

#### 方法 A：Windows 一鍵雙擊啟動（最簡單）

直接用滑鼠雙擊專案目錄裡的 **`start.bat`**，系統會自動開啟瀏覽器 `http://localhost:3000` 並啟動伺服器。

#### 方法 B：透過終端機啟動（Windows PowerShell / CMD）

```powershell
cd d:\Project\openai-api
npm start
```

（也可以直接執行 `node server.js`）

#### 方法 C：macOS / Linux 終端機啟動

```bash
cd /path/to/polyglot-scene
npm start
```

看到終端機出現以下訊息即代表啟動成功：

```text
🚀 Polyglot Scene 已啟動：http://localhost:3000
💾 教材存檔目錄：...\polyglot-scene\data\lessons
✅ 已設定 API 金鑰
```

接著打開瀏覽器前往 **[http://localhost:3000](http://localhost:3000)** 即可開始使用。

### 4. 停止伺服器

回到啟動伺服器的終端機視窗，按下 **`Ctrl + C`**（或直接關閉 `start.bat` 視窗）即可停止。

---

## 專案與資料目錄結構

```text
polyglot-scene/
├── server.js          # 本機 Node.js 後端伺服器（負責安全讀取 .env 與轉發 OpenAI API）
├── lib/               # Live 會話、語音驗證與本機快取
├── public/
│   ├── narration.js   # 播放與付費補配
│   └── index.html     # 前端網頁介面（情境生成、教材庫、批次建庫、一般對話）
├── start.bat          # Windows 一鍵啟動腳本
├── .env               # 你的 API Key 設定（不會被 Git 追蹤）
├── .env.example       # 環境變數範本
├── package.json       # 專案設定
└── data/              # 本機教材資料（部分歷史資料已納入 Git）
    ├── index.json     # 輕量教材索引清單
    └── lessons/
        └── <lesson-id>/
            ├── lesson.json     # 完整結構化教材（對話、單字、文法、Prompt、用量）
            ├── lesson.md       # 可直接閱讀／貼到 Notion 或 Obsidian 的 Markdown 檔
            ├── scene_*.webp    # 擬真實景情境照（WebP 壓縮格式）
            └── audio/
                ├── line_01_*.mp3   # 舊版錄音，需明確選播
                └── v2/             # 已驗證的 WAV
```

---

## 備份教材

新語音快取、配音請求紀錄與本機設定已列入忽略清單。歷史教材仍可能受 Git 追蹤。提交前請確認變更清單，私人教材與金鑰請留在本機。

---

## 常見問題排解

* **埠號 3000 被其他程式佔用（`EADDRINUSE`）**：
  打開 `.env` 將 `PORT=3000` 改成其他埠號（例如 `PORT=3001`），重新啟動後改開 `http://localhost:3001`。
* **網頁顯示「尚未在 .env 設定 API Key」**：
  確認檔名是 `.env` 而不是 `.env.txt`，並確認已將範例字串換成真實的 `sk-...` 金鑰。修改 `.env` 存檔後無須重啟伺服器，直接按網頁右上角「測試連線並載入模型」即可立即生效。
* **生圖時提示模型不存在**：
  點選網頁右上角「**測試連線並載入模型**」，介面會自動向 OpenAI 查詢並載入你帳號支援的生圖與聊天模型列表。
