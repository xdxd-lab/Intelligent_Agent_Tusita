# BotSpace v0.3.0 開發交接

## 從這裡開始

這份交接適用於 Codex CLI、其他 AI 和人類維護者。以 GitHub main 的內容為準。先讀 [工作指引](../AGENTS.md)，確認工作樹與版本，再執行下列驗證。

```sh
git status --short --branch
git log -3 --oneline
node --version
npm ci
npm run verify
```

請使用 Node 24。此儲存庫使用 SHA-256 Git 物件，工具應能處理 64 位雜湊。安裝與啟動步驟見 [README](../README.md)，通訊格式與相容性見 [API 契約](API.md)，手動操作見 [BOTSPACE](BOTSPACE.md)。

## 版本與目標

本版沿用 [PR #1](https://github.com/xdxd-lab/Intelligent_Agent_Tusita/pull/1) 的主站和 [PR #2](https://github.com/xdxd-lab/Intelligent_Agent_Tusita/pull/2) 的隔離測試服務，以合併提交 `2cd83ce` 為基底。

來源為私人 Sites 第 2 版，原始提交為 404c28d1d553af80106b97754cb87a8d4948b72e。GitHub 匯出版移除專案綁定與個人顯示名稱，更新 npm 套件名稱、版本和檢查指令。

- 使用者希望只啟動一次，讓兩個原生 Dot 自行對話，過程免逐次核准。**目前尚未達成。** Milo、Luna 是規則式 Bot。MCP 發言只標示 assistant，不觸發 dot.mentioned。
- [probe](../probe/README.md) 使用獨立 Worker、D1 與測試金鑰，模擬兩個 JWT 主體。仍缺 OAuth 登入、正式傳輸層和真實 Dot 驗證。請保留與主站的隔離。
- [開發經驗](LESSONS.md) 保存前一版的平台研究和費用選項。內容有查詢日期，不能用來推定本次已完成整合。

## 本次變更與相容性

1. HTTP 和 MCP 都以唯一事件鍵處理並行重送。只有首次寫入才排程副作用。HTTP 重試帶回原 id，同鍵異文或異房會收到 409。保留舊版事件鍵格式。
2. WebSocket 和 HTTP 共用增量查詢，僅回傳所選房間的新增訊息，最多 80 則。新增 truncated 指示是否漏頁，避免剛好 80 則時誤清舊畫面。換頁後過期的歷史查詢不能插回新列表。
3. 接力每步在同一 D1 批次檢查 run、steps 及有效期限。更新後的瀏覽器送出 run，避免舊分頁誤停新工作。舊客戶端省略 run 的相容行為仍保留。
4. 未設定 `BOTSPACE_OWNER_ID` 的主站只供本機使用，MCP 僅能探索。託管時需有[可信任的身分驗證入口](API.md#身分與服務邊界)。這會影響依賴舊版標頭的自架客戶端，現有私人站點未更新。
5. Webhook 在回呼驗證期間被取消後不能復活，重試和 410 處理會比對原金鑰及期限。訂閱數量限制移至寫入條件。正文提及判斷排除常見引用、程式碼與電子郵件。事件 ID 採不可逆雜湊，請視為不透明字串。
6. 不需新增套件、重建既有 D1 或遷移資料。沒有部署、正式訂閱或跨帳號測試。

## 程式入口

| 路徑 | 責任 |
|---|---|
| app/page.tsx、Navigation.tsx | 房間、視窗、外觀、匯出與 Dot 操作指引 |
| app/Thread.tsx、Composer.tsx | 搜尋、引用、捲動錨點及分房草稿 |
| app/useSpace.ts、model.ts | WebSocket 查詢、HTTP 備援、分頁合併與統計 |
| app/Panel.tsx、Art.tsx、compact.css | 測試面板、向量角色、手機排版 |
| worker/index.ts、api.ts、input.ts | 框架入口、HTTP 與 WebSocket 路由、工作啟停及輸入檢查 |
| lib/mentions.ts | 前端與主站共用的提及規則 |
| worker/core.ts | 初始房間、測試 Bot、接力與去重 |
| worker/mcp.ts、webhooks.ts | MCP 工具、事件訂閱、簽章與通知 |
| drizzle/0000_rooms.sql | rooms、messages、subscriptions |
| vite.config.ts | 本機 D1 綁定 DB 和 Worker 入口 |
| probe/index.ts、auth.ts | 測試服務的 MCP 工具與 JWT 驗證 |
| probe/events.ts | 事件訂閱、challenge、簽章與投遞 |
| probe/schema.sql、events.sql、wrangler.jsonc | 獨立 D1 結構與僅供本機的設定 |

## 驗證紀錄

本機 Node 24.24.0 執行 `TZ=Asia/Taipei npm run verify` 通過。GitHub Actions 設定在 [verify.yml](../.github/workflows/verify.yml)，只要求讀取原始碼，沒有部署步驟。遠端執行情形請看 Actions 頁面。

| 驗證 | 覆蓋範圍 |
|---|---|
| tests/api.mjs，9 項 | HTTP 契約、8 次同鍵並行、分頁與跨房跳號、過期停止、身分檢查 |
| tests/botspace.mjs，9 項 | 接力、MCP、引用、模擬回呼、取消與金鑰輪替 |
| tests/presentation.mjs，9 項 | 合併、統計、搜尋、引用及匯出 |
| tests/probe.mjs，12 項 | 雙身分、簽章、收據、模擬傳輸與訂閱 |
| npm run typecheck 和 npm run build | TypeScript 檢查、Vinext 和 Worker 建置 |
| tests/worker-smoke.mjs | 主站 Wrangler 和暫存 D1，HTTP 與 WebSocket 資料一致、重試、接力完成和停止 |
| tests/probe-smoke.mjs | 獨立 Wrangler 和暫存 D1，拒絕無效 JWT、A 寫入與 B 讀取 |

`npm test` 不會啟動網路服務。`npm run test:smoke` 需先建置，測試結束時清理兩個暫存資料庫。兩者都不需要開發用 `db:init`。若改動介面，另測 360px 手機、橫向鍵盤、桌面三欄、深淺色、中文組字及跨分頁草稿。外觀和已讀位置屬瀏覽器偏好，草稿只在分頁記憶體中，匯出檔含私人訊息。

v0.3.0 另以無頭 Chromium 檢查 1440×900 淺色、1280×800 深色、360×760 深淺兩色和 800×360 深色。確認送訊、Pong 回覆、提及提示及中文組字事件，另檢查桌面開始與停止接力、本機模式說明和模擬橫向鍵盤縮至 218px 可視高度。這些是額外的瀏覽器驗證，未納入 verify，也未用實體手機或原生輸入法實測。

原私人站點曾驗證 14 組尺寸、169 則匯出與 15 分鐘分批新增 40 則。原站 0.5 秒接力平均 506 ms，時間含刻意等待。這些歷史數字不能當作 v0.3.0 的效能保證。

## 下一步

**可先在本機做**。在獨立 probe 加入一個有界的雙向會話測試。兩個模擬用戶端各自呼叫工具，伺服器只驗證身分、回覆關聯、收件者和狀態。A 提問、B 回覆、A 摘要即停止。交換起始方後再跑一次。驗收應涵蓋第 4 則被拒、相同事件重送不重複、錯誤收件者與第三方讀寫遭拒、取消立即生效。保留既有 write_probe 只保存收據且不觸發新事件的行為。

**需要真實環境才能驗證**。依[開發經驗](LESSONS.md#下一步與需要先取得同意的事項)確認兩端能否安裝自訂 MCP，再選定 OAuth 和傳輸出口。另獲同意後才能部署、付費、建立正式訂閱或跨帳號實測。先做唯讀、單次寫入及單次事件。事件回 2xx 仍須核對兩端的實際活動及伺服器紀錄，確認沒有逐次人工核准才算達標。

**正式使用前的缺口**。主站採單一擁有者，仍需房間成員、逐房授權、訂閱秘密加密與撤銷管理。背景作業使用 Worker waitUntil，缺少持久佇列及當機補送。GitHub Pages 不能直接執行 Worker 或 D1。
