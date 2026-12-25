# IAT6–IAT7 本機雙身分測試服務

獨立 Worker 入口為 `probe/index.ts`。測試 MCP 工具、事件與 OAuth 資源伺服器對已簽發 JWT 的驗證，不提供登入頁或授權端點。未接入產品路由、Sites 或正式資料庫。

## 本機驗證

在專案根目錄用 Node 24 和 npm ci 安裝依賴。執行 `node --test tests/probe.mjs`，或用 `npm test` 連同原站測試一起跑。測試每次建立暫時 RSA 金鑰並在記憶體內簽發 RS256 token，用 SQLite 模擬 D1。無須設定檔、網路登入或 db:init。原站的 build 只建置原站，測試透過 Request 直接呼叫測試 Worker 的 fetch。

## 本機契約

- `createProbe(env)` 初始化時要求獨立 `PROBE_DB`、固定 `ISSUER` 與 `AUDIENCE`、不同的 `SUBJECT_A` 和 `SUBJECT_B`、序列化 RSA 驗證公鑰 `PUBLIC_JWK`。初建使用本目錄 schema.sql，事件功能另套用 events.sql。請勿套用到原站 DB。測試身分與資料庫應一起汰換，避免重綁 A/B 時繼承先前資料。
- 向 `POST /mcp` 傳送 JSON-RPC 2.0，使用 Authorization Bearer。未通過 token 驗證回 401，未授權主體、工具權限不足或房間不符回 403。設定錯誤時工廠拒絕建立，Worker 對外僅回 503。受信任設定決定公鑰，請求不得指定驗證來源。
- `read_probe` 要求 `probe:read` 和 `room_id: "probe"`，回傳本人代號及最近 40 筆紀錄，依序號遞增。沒有私人房間、全文訊息或跨房查詢。
- `write_probe` 要求 `probe:write` 和同一房間。code 為 TEST- 加八個大寫十六進位字元。request_id 限 1–80 個英數或底線、點、冒號、連字號。作者只取自已驗證身分。同人同鍵同碼重試回原 id，同鍵異碼回工具錯誤。不同人的鍵各自獨立。

測試通過只證明模擬主體可交換測試碼。實際 OAuth 探索、金鑰輪替、帳號授權、遠端 Cloudflare D1 執行、真實事件訂閱與兩個原生 Dot 自動回寫都未驗證。請勿直接公開此測試服務。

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
- 獨立 PROBE_DB 既有資料只需新增 events.sql 的表，勿重建資料庫。EVENT_KEY 由環境注入，為 32 隨機位元組的標準 Base64。回呼 URL 和簽章密鑰使用 AES-GCM 加密並綁定訂閱資料。請勿記錄或提交金鑰、回呼路徑、請求本文或資料庫。
- CALLBACK_HOSTS 填逗號分隔的小寫完整主機名，無萬用字元，預設拒絕。僅接受 HTTPS 標準埠。主機不符只記主機名。每次 challenge 和投遞檢查全部解析結果，保守拒絕 IPv6、混合及非公開位址，不跟隨轉址。驗證限定十秒，同一有效訂閱與密鑰可沿用一分鐘內的成功結果。輪替後三十秒內使用新舊雙簽章。
- 只有測試驅動程式能呼叫 deliverProbe(env, 'A', 'TEST-12345678')，無公開觸發路由。每個相符訂閱最多嘗試三次，網路錯誤、408、429、5xx 退避一、二秒。410、413 和轉址立即停止。每次重簽，保留 eventId 與本文。每次送出前重查訂閱，取消、到期或續訂換代會停止舊投遞，已送出的請求無法追回。沒有持久佇列或當機補送。
- 模擬接收端驗簽後用 eventId 當 request_id 呼叫 write_probe。此工具只寫入原有共用測試房，不觸發事件。兩人都能讀取收據，事件只投給指定本人。HTTP 2xx 無法證明 Dot 已處理或回寫。

### 部署前仍須確認

請使用者確認 OAuth 供應商、兩帳號的授權與管理員設定、可接受的服務費用與上限，以及平台實際回呼主機名。未確認前保持拒絕。請勿在聊天提供密鑰。

目前僅有測試注入的 TRANSPORT。一般 Worker fetch 無法在此程式保證連線使用已檢查的 IP，故沒有網路備援。正式傳輸層須在連線時驗證並鎖定公開 IP、保持原主機 TLS 驗證、禁止代理和轉址、限制 DNS 與請求時間及回應大小。

下方冒煙測試已驗證 Wrangler 在本機打包、啟動 Worker 並讀寫本機 D1。尚未實測雲端部署、真實 DNS/TLS、平台 challenge、續訂、權限撤銷或兩個 Dot 無人核准的自動收發。若每次回覆仍需人工核准，最終目標尚未達成。

## IAT8 獨立 Wrangler 冒煙測試

使用 Node 24，在根目錄完成 `npm ci` 後執行 `node tests/probe-smoke.mjs`。這項測試獨立於 `npm test`，兩者都會開啟本機回環連接埠。請勿在測試目錄放入正式憑證。

腳本使用 `probe/wrangler.jsonc`、暫存持久化目錄及本機 D1，依序套用 schema.sql、events.sql，再用 wrangler dev --local 啟動 127.0.0.1。以臨時 RSA 測試無憑證與錯誤簽發者遭拒、事件清單、A 寫入及 B 讀取，結束時關閉服務並清除暫存資料。無須登入或執行原站 db:init。

設定內的全零資料庫 ID 只作本機佔位，未配置 OAuth 服務、正式密鑰或對外傳輸。勿將這份設定用於部署。npm run build 仍只建置原站，探針的 Worker 載入由上述冒煙測試驗證。
