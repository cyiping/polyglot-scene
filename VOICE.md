# 日語錄音與補配

## 怎麼使用

日語新舊教材共用同一組下拉選單。女性預設 Harema，男性預設 Shida。按角色按鈕可以切換該句性別。手選其他聲音後，單句、連播和全篇補配都依所選音色處理。畫面標示的是 AI 語音。

* **播放、全篇連播**只讀已驗證的本機錄音，不需要金鑰。找不到相符檔案、音檔損壞或播放失敗時會停止。舊版 MP3 有獨立的「舊錄音」按鈕。舊檔名無法證明當時使用的模型，介面只依檔名提供選播。選擇 onyx 或 shimmer 後按「播放」，仍只找相符的新版錄音。要聽舊檔，請改按那一句的「舊錄音」。
* 角色旁的聲音名稱是目前選擇。換角色只改那一行，改下拉選單則影響本頁所有同一性別的角色。重開課程不會自動配音。重新載入網頁時使用日語預設。
* **補配本句、補配全篇缺音**會先列出教材、句次、音色、日文及最多計費句數。確認後只對缺少的錄音送出付費要求。取消確認不會送出。送出後才按停止，供應商仍可能計費。重新操作前可先按播放確認。
* **批次建庫**預設不配音。勾選後再確認程度、教材數、句數上限及兩個音色。批次沿用確認時的選擇，教材存檔與媒體成功數分開計算。壞檔只算該句失敗。朗讀字幕不符會跳過該篇剩餘句子，權限、限額或連線不明會停止整批，已送出部分仍可能計費。文字存檔、補量及停止條件見 [N5～N1 批次計數](README.md#日語程度與批次計數)。
* **保留壞檔**。先在檔案管理員將受損錄音移到備份位置，再明確補配。程式不會覆寫或自動修復。異常斷電留下的 `.lock` 目錄會阻止相同工作重送，須先確認沒有正在執行的工作，核對先前結果再處理。一般失敗或取消會自動釋放鎖。

## 本機 API

用同源 JSON POST 到 `/api/tts`。例如這筆要求只播放已存錄音。

```json
{"lessonId":"demo","lineIndex":0,"text":"これはペンです。","gender":"female"}
```

* 句次從 0 開始。傳教材 ID 時必須有對應的句子，省略文字及性別可直接取該句。也可以只傳文字，使用獨立的本機快取。介面另傳 `expectedGender` 防止沿用已變更的角色。前端依顯示版本、教材、句次、原句和角色檢查操作，收藏和圖片回應只更新相應欄位。
* 明確的 `voice` 優先，其次取對應的 `femaleVoice` 或 `maleVoice`。舊日語頁面每次都附上 `maleVoice=onyx`、`femaleVoice=shimmer`。同時收到這一對且未指定 `voice` 時，依新版預設處理。這組舊欄位沒有記錄手選意圖。要明確選回舊聲請傳 `voice=onyx` 或 `voice=shimmer`，新版選單會這樣送出。單獨指定一個性別的選項、其他音色組合及非日語選項照常使用。省略或空白時日語使用 `harema` / `shida`。其他語言可用 `language` 或 `lang` 指定，預設維持 `shimmer` / `onyx`。日語兩個 Live 聲音只允許 `openai-live` 搭配 `gpt-live-1.2`。手選傳統聲音使用 `openai-speech`，預設 `gpt-4o-mini-tts`。不相容的明確選擇會報錯。
* 付費生成須加 `"generate":true` 和全新的 `requestId`，建議使用 UUID。只接受 16 至 80 個英數、連字號或底線。重送同一編號只可讀取既有成果，無成果時會拒絕。選播舊檔需教材 ID、句次、`"legacy":true` 和舊版 `voice`，禁止同時要求生成。
* 成功回傳 WAV 或舊檔 MP3。標頭 `X-TTS-Voice`、`X-TTS-Provider`、`X-TTS-Model` 和 `X-TTS-Cache` 分辨音色、來源、模型及 HIT / MISS / LEGACY。舊檔模型為 unknown。傳統語音端點沒有 Live 的實際聲音回報，該路徑只能記錄請求的音色與模型。
* 快取放在教材的 `audio/v2/`，無教材 ID 時使用 `data/audio/v2/`。檔名含兩個 SHA-256。第一個涵蓋格式版本、來源、模型、音色、語言、性別與去除首尾空白的文字。第二個涵蓋第一個識別值和整份 WAV。重新讀取時會核對完整性、音訊格式及訊號。這可偵測意外損壞，無法防止有人刻意重造檔名和內容。每個教材內相同配音可跨句次共用。付費前在 `data/.voice-requests/` 排他建立工作鎖與請求紀錄。通過驗證後在同一目錄先寫暫存檔並回讀，再重新命名發布。

## 驗證範圍

依 [Live 會話](https://developers.openai.com/api/docs/guides/live-conversations)、[逐字朗讀](https://developers.openai.com/api/docs/guides/live-prompting)、[WebSocket](https://developers.openai.com/api/docs/guides/voice-websockets?api=live)、[事件規格](https://developers.openai.com/api/reference/resources/live/primary-websocket) 與 [模型頁](https://developers.openai.com/api/docs/models/gpt-live-1.2) 實作。伺服器以 TLS 連到 `wss://api.openai.com/v1/live/sessions`，沒有查詢參數、重新導向、重試或模型探查。只送 24 kHz 單聲道 PCM16，每 40 ms 一段靜音。無麥克風、工具、後端委派或遠端錄製。Live 每次限一行，最多 180 個 UTF-16 單位。拒絕控制字元和角括號，朗讀內容只當引文。正式介面含握手最多 18 秒，另限 3.5 秒結案。

依序串接每段原始字幕，保存每段起訖時間供會話內檢驗。採 NFC 正規化，忽略空白、「、。，！？」、英文驚嘆號及問號、末尾一個英文句點。其餘內容須逐字相同，不改讀音、不合併重複文字。完整比對包含關閉期間收到的資料。實際模型、音色、格式須在 `session.started` 和同一會話的 `session.closed` 都吻合。最後必須收到 `close_requested` 和有效累計秒數。

本機要求 `store: false` 和 `delegation.type: "client"`，記在 `audit.requested`。兩個事件的回覆分別記在 `audit.started` 與 `audit.final`，各自保存 `store` 和 `delegation` 的類型值，以及 `fields` 中各欄的存在與驗證狀態。不根據請求或另一事件推定回覆，也不回填先前摘要。

| 回覆 | present | state | verified | 處理 |
|---|---|---|---|---|
| 未提供 | false | missing | false | 不填值，沿用相容流程 |
| 明示 null | true | null | false | 保留 null，沿用相容流程 |
| 明示相符 | true | match | true | 保留回覆值 |
| 明示衝突 | true | conflict | false | 拒絕儲存 |
| 格式異常，例如委派物件缺少 type | true | invalid | false | 拒絕儲存 |

音訊沒有獨立的完成事件。逐段驗證 Base64 與 PCM 完整樣本，以 10 ms 視窗估算有效訊號。排除靜音、過短、異常雜訊及完全重複的長語音區塊。字幕相符後還須有相稱的語音長度與至少 400 ms 實際句尾靜音才送出關閉要求。結案時又出現語音或額外用字，整句會被拒絕。這些檢查不能證明每個音節的發音、性別聽感或絕對沒有截尾。保留完整輸出供試聽，未使用外部轉錄。

[傳統語音端點](https://developers.openai.com/api/reference/resources/audio/subresources/speech/methods/create) 的 MP3 與舊錄音先逐框檢查 MPEG Layer III。若第一框含 Info 或 Xing，依旗標逐欄比對宣告與實收總數。音框數扣除資訊框，位元組數包含資訊框，兩者都排除開頭 ID3v2 和結尾 ID3v1。任一欄矛盾即拒播、拒存，不會自動重送。即使 HTTP 長度相符且能解出聲音，也可能在完整音框的邊界被截斷。

通過結構檢查後，交給本機 FFmpeg 解碼並檢查訊號。解碼器不可用時會提示，手選傳統聲音不會在缺解碼器時送出付費請求。沒有宣告總數的舊檔仍可選播，但無法單靠解碼證明尾端沒有少掉整框。已轉成 WAV 的舊快取不含原始 MP3 框數，無法追溯這項比對。程式不會清除舊快取或裁剪停頓。

## 離線複驗

測試使用 Node.js 24、FFmpeg 和本機 Chrome 或 Edge，無需安裝 npm 套件。執行 `npm test`，或直接在專案目錄執行下列指令。若需指定瀏覽器，配音測試讀取 `TEST_CHROME`，程度測試讀取 `CHROME_PATH`。

```powershell
node --test --test-concurrency=1 test/live.test.js test/socket.test.js test/tts.test.js test/browser.test.js test/voices.test.js tests/levels.test.js tests/revision.test.js tests/consistency.test.js
```

測試僅使用替身服務、合成音與隔離瀏覽器。包含舊版 MP3、兩種日語預設、新舊聲音的手選及播放、五個級別的批次配音、拒絕權限、壞檔與防重送。測試不含私人教材、供應商錄音或金鑰。
