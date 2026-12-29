# Polyglot Scene

**多語擬真實景對話與語音教材生成工坊**（零第三方套件依賴，純 Node.js 內建模組運行）。

結合 OpenAI 對話模型、超擬真實景攝影生圖（WebP 壓縮）與男女聲自然語音合成（TTS 本機快取），讓你在本機快速建立、管理並反覆練習屬於自己的外語實景對話教材庫。

---

## 核心功能

* **擬真情境對話＋實景生圖**：自動生成自然道地的分級對話、讀音／羅馬拼音、中文翻譯、重點單字與文化小提醒，並搭配超擬真實景攝影（直接輸出 WebP 格式，單張僅約 130～200 KB）。
* **男女聲自動配音＋本機 MP3 快取**：自動區分角色性別並配置男／女聲（可單句點擊切換），首次播放後自動存於本機 `audio/`，重播零延遲、零額外費用。
* **全篇對話連播＋自動捲動**：播放時頂部標題與左側情境照固定不動，右側對話區自動平滑捲動至正在朗讀的句子。
* **本機教材庫與多圖比較**：所有教材自動存於 `data/lessons/`，支援關鍵字搜尋、程度篩選、收藏、多版本圖片縮圖切換與 Markdown 匯出。
* **批次建庫工具**：自動規劃不重複的生活情境主題，批次生成大量分級教材並即時存檔，可隨時安全暫停。
* **字體即時縮放**：右上角內建 `A- / A+` 縮放控制（自動記憶偏好）。

## 日語程度與批次計數

單篇可選 N5～N1 或商業敬語，預設 N4、6 句，可改為 4 或 8 句。從教材庫重開時會帶回原程度和支援的句數。N2 練習明說條件與取捨，N1 練習從上下文讀出保留、轉折與言外之意。商業敬語另練習依職務與關係選擇得體的說法。

批次預設仍為 N5、10 則，沿用單篇的句數。每次只做一個程度，N2、N1 須自行選取後按「開始批次建庫」。教材庫維持 N5、N4、N3 各 100 則的進度目標，其他程度只列已存數。重新開啟頁面不會自動建庫或續跑。

批次以文字教材成功存檔數為準。部分失敗會再規劃缺額，**實際請求數可能多於目標，並可能增加費用**。整輪零成功就停止，圖片或配音失敗另計。按停止後，已送出的請求仍可能完成並計費，系統不再送出下一個生成請求。若中斷時無法確認存檔結果，請先查看教材庫。

詳見[同情境的 N2、N1 離線示例與驗收方法](docs/japanese-levels.md)。

---

## 地端獨立啟動方法（不需要 Antigravity / AGY）

本專案是完全獨立的本機網頁應用，**不需要安裝或開啟 Antigravity（AGY）**，只要電腦有安裝 **Node.js** 即可直接運行，且**完全不需要執行 `npm install`**。

### 1. 環境需求

* **Node.js 18 以上**（建議安裝官方 LTS 版本：[https://nodejs.org/](https://nodejs.org/)）
* 一組有效的 **OpenAI API Key**（可於 [platform.openai.com/api-keys](https://platform.openai.com/api-keys) 建立）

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
📁 .env 路徑：...\polyglot-scene\.env
💾 教材存檔目錄：...\polyglot-scene\data\lessons
✅ 已偵測到 OPENAI_API_KEY (sk-proj...xxxx)
```

接著打開瀏覽器前往 **[http://localhost:3000](http://localhost:3000)** 即可開始使用。

### 4. 停止伺服器

回到啟動伺服器的終端機視窗，按下 **`Ctrl + C`**（或直接關閉 `start.bat` 視窗）即可停止。

---

## 專案與資料目錄結構

```text
polyglot-scene/
├── server.js          # 本機 Node.js 後端伺服器（負責安全讀取 .env 與轉發 OpenAI API）
├── public/
│   └── index.html     # 前端網頁介面（情境生成、教材庫、批次建庫、一般對話）
├── start.bat          # Windows 一鍵啟動腳本
├── .env               # 你的 API Key 設定（不會被 Git 追蹤）
├── .env.example       # 環境變數範本
├── package.json       # 專案設定
└── data/              # 自動生成的本機教材資料（預設不納入 Git）
    ├── index.json     # 輕量教材索引清單
    └── lessons/
        └── <lesson-id>/
            ├── lesson.json     # 完整結構化教材（對話、單字、文法、Prompt、用量）
            ├── lesson.md       # 可直接閱讀／貼到 Notion 或 Obsidian 的 Markdown 檔
            ├── scene_*.webp    # 擬真實景情境照（WebP 壓縮格式）
            └── audio/          # 男女聲 TTS 朗讀 MP3 本機快取
                └── line_01_*.mp3
```

---

## 備份與上傳 GitHub 說明

* **預設安全設定**：`.gitignore` 預設忽略 `.env` 與 `data/`，所以 `git push` 只會上傳程式碼，不會外洩金鑰或推入大量媒體檔。
* **如果想連同教材一起備份到 GitHub**：
  * 因為情境圖已採用 WebP 壓縮（每張約 130～200 KB），即使累積 **300 則完整教材（含圖與男女配音）** 總容量也僅約 **130 MB**，遠低於 GitHub 1 GB 建議上限。
  * 若要將教材納入版控，只需刪除 `.gitignore` 中的 `data/` 這一行（**切記保留 `.env` 不要刪**）。

---

## 常見問題排解

* **埠號 3000 被其他程式佔用（`EADDRINUSE`）**：
  打開 `.env` 將 `PORT=3000` 改成其他埠號（例如 `PORT=3001`），重新啟動後改開 `http://localhost:3001`。
* **網頁顯示「尚未在 .env 設定 API Key」**：
  確認檔名是 `.env` 而不是 `.env.txt`，並確認已將範例字串換成真實的 `sk-...` 金鑰。修改 `.env` 存檔後無須重啟伺服器，直接按網頁右上角「測試連線並載入模型」即可立即生效。
* **生圖時提示模型不存在**：
  點選網頁右上角「**測試連線並載入模型**」，介面會自動向 OpenAI 查詢並載入你帳號支援的生圖與聊天模型列表。
