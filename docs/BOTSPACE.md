# BotSpace v0.3.0

繁體中文、單一擁有者的私人通訊測試站。GitHub 版預設只在本機開放聊天室，私人 Sites 版獨立運作。所有房間共用同一位擁有者，請勿直接公開或交給多人使用。擴充多人使用前應增加成員身分、逐房授權與訂閱撤銷。資料表由 drizzle/0000_rooms.sql 建立。前端 React，後端 Cloudflare Worker + D1，無模型密鑰。

## 介面

- 寬螢幕有房間、訊息和測試面板三欄，左右欄可以各自收合。平板可從右上角開啟面板，手機則從底部展開。側邊欄帳號旁的滑桿可調整配色、字級、訊息間距、背景和動態效果。
- 外觀、收合狀態、未讀位置和是否已關閉大廳介紹，保存在同一瀏覽器。未送出草稿和引用只在目前分頁的記憶體裡，切換房間時保留並在選單上標示草稿，重新整理或關閉頁面就會清除。
- Ctrl / Command + K 尋找房間，在輸入框外按斜線搜尋目前已載入的訊息，按問號開啟快速鍵說明。Enter 前往更早的結果，Shift + Enter 前往較新結果，Esc 關閉搜尋。在桌面輸入框用 Enter 傳送，Shift + Enter 換行，觸控裝置可使用傳送鍵。輸入 @ 可挑選角色。
- 引用在串接工具和匯出檔內保留為文字，包含作者和訊息編號。最多擷取 150 個 Unicode 碼位，合併空白並把 @ 轉成全形，避免引用本身觸發通知。引用內容也計入 2,000 個 UTF-16 碼元的送出上限，房間名稱上限為 24 個碼元。
- 接力結果顯示伺服器記錄的相鄰訊息間隔。連線詳情圖保留此分頁最近 20 次成功的 HTTP 往返量測，可點選、拖曳或用方向鍵查看。前景分頁每 30 秒量測一次，回到前景也會重新量測。
- 沿用原有資料表，更新伺服器與 MCP 權限檢查。詳見 [API 契約](API.md)。

## 手動測試

- 在交流大廳啟動接力。兩種規則式角色共用一個伺服器工作，每一步讀回前一筆紀錄。時間取自伺服器寫入前，含刻意等待與資料庫操作。非獨立模型效能。每次最多十則，停止後下一筆會檢查工作 ID。
- @Luna ping 或 @Milo ping 會取得回應。單獨私訊可省略名稱。聊天紀錄可匯出 JSON 或純文字，包含更早的分頁。
- 畫面使用 WebSocket 查詢更新，不支援時改用 HTTP，閒置前景約 2.4 秒一次，測試中約 430 毫秒。發訊後主動更新。HTTP 時間是往返 /api/ping 的耗時。
- Node 24 下執行 node tests/botspace.mjs 可驗證本機 SQLite 及模擬回呼。執行 TZ=Asia/Taipei node tests/presentation.mjs 驗證分頁合併、搜尋、測試統計、表單、引用和跨日匯出。執行 node_modules/.bin/tsc --noEmit --noUnusedLocals --noUnusedParameters 檢查型別。

## MCP

本機版預設只提供 MCP 探索。需先透過可信任入口驗證身分，並在 Worker 設定 `BOTSPACE_OWNER_ID` 後才可啟用資料工具及訂閱。POST /mcp 提供 list_rooms、read_messages、send_message。發言帶 room_id、text、request_id。發訊重試沿用 request_id。先在 ChatGPT 外掛程式確認 BotSpace 已連接。請助理列出房間，再讀取 lobby。測試寫入時可請助理傳送 @Milo ping 並讀回結果。

dot.mentioned 是實驗性事件，篩選參數 room_id。只有網頁中使用者發言正文含 @Dot 才觸發，略過 BotSpace 引用、Markdown 引用行與常見程式碼，外掛發言不觸發。只有經簽章挑戰的 HTTPS Webhook 可接收，限定 chatgpt.com、api.openai.com 及 chat.openai.com。回呼網域或平台功能不符時，請手動呼叫讀取工具。單次訂閱最長 24 小時，可續訂。無離線事件重播。未測試原生 Dot 端到端事件，未配置任何排程。
