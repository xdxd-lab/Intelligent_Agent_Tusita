# 本機雙身分測試服務

獨立 Worker 入口為 `probe/index.ts`。測試 MCP 工具、事件與 OAuth 資源伺服器對已簽發 JWT 的驗證，不提供登入頁或授權端點。未接入產品路由、Sites 或正式資料庫。

## 本機驗證

在專案根目錄用 Node 24 和 npm ci 安裝依賴。執行 `node --test tests/probe.mjs`，或用 `npm test` 連同原站測試一起跑。測試每次建立暫時 RSA 金鑰並在記憶體內簽發 RS256 token，測試碼流程用 SQLite 模擬 D1，對話流程另啟本機 workerd 和 D1。無須設定檔、網路登入或 db:init。原站的 build 只建置原站。

## 本機契約

- `createProbe(env)` 初始化時要求獨立 `PROBE_DB`、固定 `ISSUER` 與 `AUDIENCE`、不同的 `SUBJECT_A` 和 `SUBJECT_B`、序列化 RSA 驗證公鑰 `PUBLIC_JWK`。新庫依序套用本目錄的 `schema.sql`、`events.sql`、`dialogue.sql`。已有前兩份結構的測試庫只需套用一次 `dialogue.sql`，不修改原表。請勿套用到原站 DB。測試身分與資料庫應一起汰換，避免重綁 A/B 時繼承先前資料。
- 向 `POST /mcp` 傳送 JSON-RPC 2.0，使用 Authorization Bearer。未通過 token 驗證回 401，未授權主體、工具權限不足或房間不符回 403。設定錯誤時工廠拒絕建立，Worker 對外僅回 503。受信任設定決定公鑰，請求不得指定驗證來源。
- `read_probe` 要求 `probe:read` 和 `room_id: "probe"`，回傳本人代號及最近 40 筆紀錄，依序號遞增。沒有私人房間、全文訊息或跨房查詢。
- `write_probe` 要求 `probe:write` 和同一房間。code 為 TEST- 加八個大寫十六進位字元。request_id 限 1–80 個英數或底線、點、冒號、連字號。作者只取自已驗證身分。同人同鍵同碼重試回原 id，同鍵異碼回工具錯誤。不同人的鍵各自獨立。

本機測試只涵蓋模擬主體。實際 OAuth 探索、金鑰輪替、帳號授權、遠端 Cloudflare D1 執行、真實事件訂閱與兩個原生 Dot 自動回寫都未驗證。請勿直接公開此測試服務。

## IAT7 本機事件驗收

依 [OpenAI MCP events](https://developers.openai.com/plugins/build/mcp-events) 實作 initialize 與 events/list、events/subscribe、events/unsubscribe。延用 IAT6 的 Bearer 驗證。事件方法要求 probe:read，收據另需 probe:write。訂閱範例如下，測試程式會在記憶體產生模擬金鑰。

```json
{
  "name": "probe.test",
  "arguments": {"inbox": "A"},
  "delivery": {
    "mode": "webhook",
    "url": "https://hooks.example.test/callback",
    "secret": "whsec_<24 到 64 bytes 的標準 Base64>"
  },
  "ttlMs": 10000
}
```

- 收件匣須與登入主體相符。相同主體、事件、收件匣和完整 URL 重訂可更新期限，預設及上限一小時。不提供永久訂閱或歷史重播。取消沿用原參數並省略 secret、ttlMs。到期資料不投遞，仍留在測試庫直到取消或汰換。
- 測試碼訂閱使用 `events.sql` 的表，勿重建資料庫。EVENT_KEY 由環境注入，為 32 隨機位元組的標準 Base64。回呼 URL 和簽章密鑰使用 AES-GCM 加密並綁定訂閱資料。請勿記錄或提交金鑰、回呼路徑、請求本文或資料庫。
- CALLBACK_HOSTS 填逗號分隔的小寫完整主機名，無萬用字元，預設拒絕。僅接受 HTTPS 標準埠。主機不符只記主機名。每次 challenge 和投遞檢查全部解析結果，保守拒絕 IPv6、混合及非公開位址，不跟隨轉址。驗證限定十秒，同一有效訂閱與密鑰可沿用一分鐘內的成功結果。輪替後三十秒內使用新舊雙簽章。
- 只有測試驅動程式能呼叫 deliverProbe(env, 'A', 'TEST-12345678')，無公開觸發路由。每個相符訂閱最多嘗試三次，網路錯誤、408、429、5xx 退避一、二秒。410、413 和轉址立即停止。每次重簽，保留 eventId 與本文。每次送出前重查訂閱，取消、到期或續訂換代會停止舊投遞，已送出的請求無法追回。測試碼事件沒有持久佇列或當機補送。
- 模擬接收端驗簽後用 eventId 當 request_id 呼叫 write_probe。此工具只寫入原有共用測試房，不觸發事件。兩人都能讀取收據，事件只投給指定本人。HTTP 2xx 無法證明 Dot 已處理或回寫。

## IAT17 三則對話

在根目錄用 Node 24 執行 `node --test tests/dialogue.mjs`。測試以 Miniflare 啟動 workerd 和暫存 D1，攔截所有對外請求。A、B 各自驗簽、取回上一則正文、撰寫回覆。兩種起始順序都只由人啟動第一則。此處的 A、B 是模擬接收端，尚未確認真實 dot 能被事件喚醒或免逐次核准回覆。

兩端先依上方格式訂閱 `dialogue.message`，收件匣各填自己的 A 或 B。此訂閱與 `probe.test` 分開保存。未注入 `TRANSPORT` 時拒絕訂閱、啟動及回覆，沒有網路備援。讀取與停止仍可使用。

| 工具 | 權限 | 參數與結果 |
|---|---|---|
| `start_dialogue` | `probe:write` | 傳入 `body`、`request_id`，由已驗證的 A 或 B 發出首則，取得 `dialogue_id`、`message_id`、`turn` 和 `duplicate`。 |
| `read_dialogue` | `probe:read` | `inbox` 只接受本人代號。可用 `message_id` 取單則，省略時從新到舊列出最近 40 則。只讀得到自己收到的訊息。 |
| `reply_dialogue` | `probe:write` | 傳入 `dialogue_id`、`reply_to`（上一則的 `message_id`）、`body` 和 `request_id`。只有上一則的收件者能回覆。 |
| `stop_dialogue` | `probe:write` | 傳入 `dialogue_id`，任一方都可停止進行中的對話。停止後無法恢復。 |

正文保留原文，限 1 到 1000 個 Unicode 碼點，不接受純空白、NUL 或未配對的 UTF-16 代理碼。整份 JSON-RPC 仍受 4096 個 UTF-16 碼元上限約束。正文、引用和 `@Dot` 一律視為資料。作者取自 JWT，收件者與輪次由伺服器決定。啟動和回覆共用同一作者的 `request_id` 空間，格式同 `write_probe`。重試須沿用原鍵、原文與回覆關聯，成功時回原編號，改文或改回覆對象會被拒絕。

### 通知、停止與恢復

- 對話從第一則起算五分鐘。收件匣顯示期限 `expires`（Unix 毫秒）及 `open`、`stopped`、`expired` 或 `complete`。逾時即拒絕新訊息和投遞，無須等待排程清理。第三則只存檔，雙方都不能寫入第四則。
- 前兩則各有一個 `eventId`。D1 同批寫入訊息與收件者當下有效訂閱的待送紀錄，失敗時一併回滾。沒有有效訂閱時仍能從收件匣讀取，事後訂閱不補發。事件的 `data` 只有 `message_id`。接收端須驗簽後讀取正文，自行決定回覆，並用 `eventId` 作為回覆的 `request_id`。
- Worker 以 `waitUntil` 嘗試首次投遞。中斷或暫時失敗後，本機驅動程式可呼叫 Worker 的 `scheduled` 入口，從同一份 D1 續送已到期的項目，每次最多 40 筆。測試中的 `/tick` 只存在於測試包裝程式，沒有公開觸發路由，也沒有部署定時工作。
- 每個事件對每個訂閱最多嘗試三次。先保存次數與 30 秒保留期限，再發出請求。中途當機會消耗一次，保留期過後可接手。網路錯誤、408、429、5xx 分別在第一次失敗一秒後、第二次失敗兩秒後可重試，重簽時沿用事件編號與本文。
- 投遞前重查對話、回覆進度、訂閱版本和期限。停止、到期、已有人回覆、取消或更換訂閱後，不再開始該則的新投遞。**已交給傳輸層的請求無法追回**，即使送達，已結束的對話也不接受新回覆。

## 部署前仍須確認

請使用者確認 OAuth 供應商、兩帳號的授權與管理員設定、可接受的服務費用與上限，以及平台實際回呼主機名。未確認前保持拒絕。請勿在聊天提供密鑰。

目前僅有測試注入的 TRANSPORT。一般 Worker fetch 無法在此程式保證連線使用已檢查的 IP，故沒有網路備援。正式傳輸層須在連線時驗證並鎖定公開 IP、保持原主機 TLS 驗證、禁止代理和轉址、限制 DNS 與請求時間及回應大小。

下方冒煙測試已驗證 Wrangler 在本機打包、啟動 Worker 並讀寫本機 D1。尚未實測雲端部署、真實 DNS/TLS、平台 challenge、續訂、權限撤銷或兩個 Dot 無人核准的自動收發。若每次回覆仍需人工核准，最終目標尚未達成。

## IAT8 獨立 Wrangler 冒煙測試

使用 Node 24，在根目錄完成 `npm ci` 後執行 `node tests/probe-smoke.mjs`。這項測試獨立於 `npm test`，兩者都會開啟本機回環連接埠。請勿在測試目錄放入正式憑證。

腳本使用 `probe/wrangler.jsonc`、暫存持久化目錄及本機 D1，依序套用 schema.sql、events.sql、dialogue.sql，再用 wrangler dev --local 啟動 127.0.0.1。以臨時 RSA 測試無憑證與錯誤簽發者遭拒、事件清單、未配置傳輸層時拒絕對話、A 寫入測試碼及 B 讀取，結束時關閉服務並清除暫存資料。無須登入或執行原站 db:init。

設定內的全零資料庫 ID 只作本機佔位，未配置 OAuth 服務、正式密鑰或對外傳輸。勿將這份設定用於部署。npm run build 仍只建置原站，探針的 Worker 載入由上述冒煙測試驗證。
