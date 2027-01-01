# 日語錄音與補配

## 怎麼使用

在「情境生成」的句數下方設定人物 A、B。兩人都有姓名、身分、說話方式及音色。預設 A 用 Shida，B 用 Harema，可以互換或選同一種音色。選單由本機服務提供，實際使用需有相應權限。批次頁另有一組設定，開始時固定，逐篇各自存檔。

* **先生成教材，再確認配音**。單篇生成對話時另存新課，不會順帶配音。從歷史教材庫重開會載入該課人物。編輯區的選擇只套用於下次生成的新課。改姓名、身分、說話方式或音色不會發出請求，原課的播放與補配仍用原課設定。

* **播放、全篇連播**只讀已驗證的本機錄音，不需要金鑰。找不到相符檔案、音檔損壞或播放失敗時會停止。舊版 MP3 有獨立的「舊錄音」按鈕。舊檔名無法證明當時使用的模型，介面只依檔名提供選播。選擇 onyx 或 shimmer 後按「播放」，仍只找相符的新版錄音。要聽舊檔，請改按那一句的「舊錄音」。
* **舊課**保留原本的男、女聲查找目標，預設分別為 Shida 與 Harema。切換該句的目標僅影響本頁，不會更新舊檔。重開時，系統從本課逐句核對 v2 參數鍵、檔案摘要和 WAV。只有唯一對應的檔案才會顯示快取參數。其他查找參數有快取時仍保留目前選擇。單句與全篇播放會在取得檔案及使用查找結果前，再以本課所有句子核對這組完整參數。開課後才出現的共用鍵、重複檔或內容不符也會顯示「待查」並停止。查找確認缺檔時會清除該參數的已核對標示，還原後須重新核對才會恢復。快取參數、MP3 檔名及 Speech 請求都無法證明人耳聽到的音色或原始選擇。
* **雙人物錄音**在重開時區分指定音色與已登錄錄音。同課同句的完整設定、檔案與登錄吻合才顯示登錄。已存在但未登錄的相符快取會標為待查。開課不會寫回檔案、補配或代選音色。
* **補配本句、補配全篇缺音**會先列出教材、句次、音色、日文及最多計費句數。確認後只對缺少的錄音送出付費要求。取消確認不會送出。送出後才按停止，供應商仍可能計費。重新操作前可先按播放確認。
* **批次建庫**預設不配音。勾選後再確認程度、教材數、句數上限及兩個音色。批次沿用確認時的選擇，教材存檔與媒體成功數分開計算。壞檔只算該句失敗。朗讀字幕不符會跳過該篇剩餘句子，權限、限額或連線不明會停止整批，已送出部分仍可能計費。文字存檔、補量及停止條件見 [N5～N1 批次計數](README.md#日語程度與批次計數)。
* **保留原檔**。遇到錄音損壞、缺漏或與已存配音紀錄不符時，停止該句，不會自動改聲或重建。請先核對原檔及備份。異常斷電留下的 `.lock` 會阻止相同工作重送。一般失敗或取消會自動釋放本次工作鎖。

## 本機 API

### 雙人物教材

`GET /api/voices` 從本機 Live 和 Speech 實作的清單提供 `voiceId`、`voiceName`、`provider`、`model`。不查帳號，也不探測模型。`POST /api/batch/topics` 與 `POST /api/jp-lesson` 都接受同一組 `speakers`，整欄省略時使用兩人預設。傳入時需恰有 A、B 各一位，三個文字欄必填，姓名最長 40，身分與說話方式各 120 個 UTF-16 單位。顯示名稱可省略，由服務依 ID 填入。

```json
{
  "turns": 4,
  "scenario": "在陶藝工作室確認開課時間",
  "speakers": [
    {"speakerId":"A","name":"澪","identity":"陶藝學徒","speakingStyle":"謹慎，先確認細節","voiceId":"harema","voiceName":"Harema"},
    {"speakerId":"B","name":"凪","identity":"工作室主人","speakingStyle":"帶著笑意，短句回應","voiceId":"shida","voiceName":"Shida"}
  ]
}
```

文字模型只需要人物描述與 ID，兩人都必須出場，可連續發話。模型無權設定音色或錄音來源。原始教材 JSON 在同一物件重複使用 `speakerId`（含解碼後同名的跳脫鍵）會在存檔前拒收，回傳 HTTP 502 與 `X-Lesson-Write: not-started`。批次依原有進度補足缺額。單篇送出後仍可編輯下一篇人物，結果使用送出時的人物，只有開啟既有教材時才會將已存人物帶回編輯區。

服務依 ID 填入 `lesson.dialogue[].speaker`。新課 Markdown 逐句列出 ID 與姓名，另列人物身分、說話方式、指定音色名稱及 ID。實際錄音依同課 JSON 登錄，開啟或播放舊課不改寫原檔。每課的 `lesson.json` 頂層保留 `speakers` 和 `recordings`。說話方式影響對話撰寫，也用於支援指令的 Speech 朗讀。Live 沿用逐字朗讀與字幕核對流程。

以同源 JSON 送出 `POST /api/tts`。以下要求只讀教材第一句的已存錄音。

```json
{"lessonId":"demo","lineIndex":0,"speakerId":"B","voice":"shida"}
```

* 必須帶該句的 `speakerId`。若附上文字、音色、模型、來源或 `expectedSpeakers`，須與已存內容相符。網頁會送出完整的兩人設定以偵測過期頁面，並核對回應的 `X-TTS-Lesson`、`X-TTS-Line`、`X-TTS-Speaker` 和下述音訊標頭。
* `audio/v3/` 的快取識別包含格式版本、教材 ID、句次、人物 ID、完整兩人設定、服務來源、模型、語言、音色與文字。檔名第二段核對快取識別與 WAV 內容。只在檔案通過驗證後以同目錄暫存檔更新 JSON。配音不改寫索引或 Markdown。若 WAV 已成功保存但 JSON 寫入失敗，播放會提示未登錄。再次明確補配可連結同一份已核對的檔案，不再要求供應商生成。
* `recordings` 以從 0 起算的句次為鍵。每筆含 `speakerId`、`voiceId`、`voiceName`、`provider`、`model`、`file`（相對課程目錄）、`sha256`（整份 WAV）及 `evidence`。`live-session` 表示核對過開、閉會話的回報，`speech-request` 只表明送出的參數。雜湊用途是確認檔案一致，無法證明真人聽感。
* 單播、連播及補配都會比對實收 WAV 的 SHA-256 與當課該句的登錄。當頁尚無登錄時，另讀本機 `GET /api/lessons/<id>`，核對人物、原句、音色、來源與摘要後才更新當頁。回應中的 `unavailableRecordings` 僅提示檔案狀態，不寫回教材。已登錄但缺檔或檔案不符時，播放與補配均回 409。請核對並還原該筆原始錄音，再按播放。

### 舊課與純文字請求

舊課沒有兩人設定。以下為舊介面播放範例。

```json
{"lessonId":"demo","lineIndex":0,"text":"これはペンです。","gender":"female"}
```

* 句次從 0 開始。傳教材 ID 時必須有對應的句子，省略文字及性別可直接取該句。也可以只傳文字，使用獨立的本機快取。介面另傳 `expectedGender` 防止沿用已變更的角色。前端依顯示版本、教材、句次、原句和角色檢查操作，收藏和圖片回應只更新相應欄位。
* 明確的 `voice` 優先，其次取對應的 `femaleVoice` 或 `maleVoice`。舊日語頁面每次都附上 `maleVoice=onyx`、`femaleVoice=shimmer`。同時收到這一對且未指定 `voice` 時，依新版預設處理。這組舊欄位沒有記錄手選意圖。要明確選回舊聲請傳 `voice=onyx` 或 `voice=shimmer`，新版選單會這樣送出。單獨指定一個性別的選項、其他音色組合及非日語選項照常使用。省略或空白時日語使用 `harema` / `shida`。其他語言可用 `language` 或 `lang` 指定，預設維持 `shimmer` / `onyx`。日語兩個 Live 聲音只允許 `openai-live` 搭配 `gpt-live-1.2`。手選傳統聲音使用 `openai-speech`，預設 `gpt-4o-mini-tts`。不相容的明確選擇會報錯。
### 共同的配音規則

* 付費生成須加 `"generate":true` 和全新的 `requestId`，建議使用 UUID。只接受 16 至 80 個英數、連字號或底線。重送同一編號只可讀取既有成果，無成果時會拒絕。選播舊檔需教材 ID、句次、`"legacy":true` 和舊版 `voice`，禁止同時要求生成。
* 成功回傳 WAV 或舊檔 MP3。標頭 `X-TTS-Voice`、`X-TTS-Provider`、`X-TTS-Model` 和 `X-TTS-Cache` 分辨音色、來源、模型及 HIT / MISS / LEGACY。舊檔模型為 unknown。傳統語音端點沒有 Live 的實際聲音回報，該路徑只能記錄請求的音色與模型。
* 舊課快取放在教材的 `audio/v2/`，無教材 ID 時使用 `data/audio/v2/`。檔名含兩個 SHA-256。第一個涵蓋格式版本、來源、模型、音色、語言、性別與去除首尾空白的文字。第二個涵蓋第一個識別值和整份 WAV。重新讀取時會核對完整性、音訊格式及訊號。這可偵測意外損壞，無法防止有人刻意重造檔名和內容。舊課的鍵未含句次，若以相同查找參數可對到本課多句，便無法確認錄音歸屬。此時不會播放該快取或轉去補配，獨立的舊 MP3 按鈕仍可用。付費前在 `data/.voice-requests/` 排他建立工作鎖與請求紀錄。通過驗證後在同一目錄先寫暫存檔並回讀，再重新命名發布。

## 兩份獨立教材庫如何交付同一課

這是離線交付步驟。兩端都需要能讀取雙人物及 v3 錄音的同版程式。舊版可能在播放時直接向上游請求配音。保留各端獨立的金鑰設定，播放端不需要金鑰。以下流程只在兩份隔離假庫測過。

1. 在有權生成的一端完成教材，逐句確認有對應的錄音與雜湊。等該課沒有未完成的寫入，再取得一致副本。確認維護範圍、目標備份和寫入互斥，遇到既有鎖或無法確認的狀態即停止。
2. 取該筆 `data/index.json` 項目及 `data/lessons/<id>/` 內的 `lesson.json`、`lesson.md`、每筆 `recordings[].file` 指向的 WAV。有圖時另含該課圖片與封面。只收錄課程內的相對路徑和一般檔案，逐檔比對 SHA-256。排除環境設定、請求紀錄、鎖、暫存檔與其他課程。
3. 確認接收端目錄、索引都沒有同一 ID。發現衝突時停下核對，勿改 ID、覆蓋或整庫替換。維持原相對路徑，在暫存位置驗妥內容後發布至目標課程目錄，再將該筆合入目標本身的索引，以暫存檔替換索引。若中斷則依備份和已發布的檔案核對，不自動重做。
4. 從接收端歷史教材庫開啟，核對人物與逐句順序，再用「播放」或「全篇連播」。相符檔案應只回傳 HIT，無須手選音色、同步目錄或呼叫上游。未帶齊音檔時該句不可播。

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
node --test --test-concurrency=1 test/live.test.js test/socket.test.js test/tts.test.js test/browser.test.js test/voices.test.js test/speakers.test.js tests/levels.test.js tests/revision.test.js tests/consistency.test.js
```

[錄音顯示離線測試](test/recording-evidence.test.js) 可用 `node --test --test-concurrency=1 test/recording-evidence.test.js` 執行。它在記憶體內核對登錄、舊課查找、重開和按鈕目標，不啟動站台或呼叫語音服務。

[雙人物續修測試](test/speaker-revision.test.js) 使用原始 JSON、同名同文對話、兩份假庫的實際 Markdown 下載、等長錯誤 WAV、登錄中斷和延遲送達的回應。可單獨執行 `node --test --test-concurrency=1 test/speaker-revision.test.js`。如需保留合成頁面、下載內容、請求計數與雜湊，請將 `PM66_R1_PROOF` 指向工作樹外新建的空目錄。

[雙人物測試](test/speakers.test.js) 包含兩人同名同音、非交替發言、兩篇批次、關頁重開、無金鑰假庫、原音保留及寫入失敗。若需留存四張合成頁面截圖，可將 `PM66_EVIDENCE` 設為工作樹外新建的空目錄。測試只使用替身服務、合成音與隔離瀏覽器。包含舊版 MP3、兩種日語預設、新舊聲音的手選及播放、五個級別的批次配音、拒絕權限、壞檔與防重送。測試不含私人教材、供應商錄音或金鑰。
