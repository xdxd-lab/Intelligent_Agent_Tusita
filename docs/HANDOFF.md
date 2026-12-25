# BotSpace v0.2 開發交接

來源為私人 Sites 第 2 版，原始提交為 404c28d1d553af80106b97754cb87a8d4948b72e。GitHub 匯出版移除專案綁定與個人顯示名稱，更新 npm 套件名稱、版本和檢查指令。MCP 介面仍沿用 0.1.0。

## 接手先讀

1. [AGENTS.md](../AGENTS.md)：開發規則與安全界線。
2. [README.md](../README.md)：安裝與本機啟動。
3. 本文件，再看 [開發經驗](LESSONS.md)：目標、驗收定義、平台限制、缺口與下一步。
4. [probe/README.md](../probe/README.md)：獨立測試服務的契約與限制。
5. 需要操作聊天室時看 [BOTSPACE.md](BOTSPACE.md)。

接著執行 `git status`，保留既有變更。

## 現況

- 目標是人啟動一次後兩個 dot 互相對話、免逐次核准。**尚未達成**，也未以任何原生 dot 實測。
- BotSpace 主站只有網頁發送且正文含 `@Dot` 的真人訊息才會觸發通知流程，MCP 發言分不出是哪個助理。
- `probe/` 是與主站隔離的本機測試服務。以兩個模擬身分在 workerd 和本機 D1 驗證 A→B→A 與 B→A→B，第三則自動停止。沒有正式傳輸層、授權端點，也未部署。
- 沒有 CI。repo 使用 SHA-256 物件格式。

## 程式入口

| 路徑 | 責任 |
|---|---|
| app/page.tsx、Navigation.tsx | 房間、視窗、外觀、匯出與 Dot 操作指引 |
| app/Thread.tsx、Composer.tsx | 搜尋、引用、捲動錨點及分房草稿 |
| app/StatusLine.tsx、status.css | Bot 名稱後的用量、私訊狀態列與控制窗。用量欄位由 model.ts 的 botUsage 統一提供，目前無資料來源。 |
| app/useSpace.ts、model.ts | WebSocket 查詢、HTTP 備援、分頁合併與統計 |
| app/Panel.tsx、Art.tsx、compact.css | 測試面板、向量角色、手機排版 |
| worker/index.ts | HTTP 路由、WebSocket、工作啟停 |
| worker/core.ts | 初始房間、測試 Bot、接力與去重 |
| worker/mcp.ts | MCP 工具、事件訂閱、簽章與通知 |
| drizzle/0000_rooms.sql | rooms、messages、subscriptions |
| drizzle/0001_subscription_verification.sql | 訂閱版本、驗證代號與驗證期限 |
| vite.config.ts | 本機 D1 綁定 DB 和 Worker 入口 |
| probe/index.ts、auth.ts | 測試服務的 MCP 工具與 JWT 驗證 |
| probe/events.ts | 事件訂閱、challenge、簽章與投遞 |
| probe/dialogue.ts、dialogue.sql | 三則對話、私人收件匣、停止與持久投遞紀錄 |
| probe/schema.sql、events.sql、wrangler.jsonc | 獨立 D1 結構與僅供本機的設定 |

## 資料與驗收

發訊由 /api/send 寫入 D1，伺服器依提及或私訊對象回覆。前端以 /api/live 查詢是否有更新，必要時使用 /api/state；有更新時回傳最近的訊息由前端合併去重。每次歷史查詢最多 80 則。外觀與已讀位置屬瀏覽器偏好，草稿只在分頁記憶體中。匯出檔含私人訊息。

原站開發期間在雲端 Chrome 預覽驗證過 14 組尺寸、跨日分隔、169 則匯出和 15 分鐘分批增加 40 則。最後一次 0.5 秒接力測得平均 506 ms，含刻意等待，不代表模型推理速度。以上為原站紀錄，本倉庫未重測。未以實體手機或兩個原生 Dot 做端到端驗證。

## 怎麼驗證

Node 24。沒有 `npm` 時可透過 corepack 取得。

```sh
npm ci
npm test
npm run typecheck
npm run build
node tests/probe-smoke.mjs
```

- `npm test` 共 60 項，包含 tests/botspace.mjs（記憶體 SQLite 與模擬 Webhook，12 項）、tests/worker.mjs（workerd 與本機 D1，7 項）、tests/presentation.mjs（前端資料邏輯與狀態列偏好，15 項）、tests/probe.mjs（測試碼與事件，12 項）以及由它載入的 tests/dialogue.mjs（對話，14 項）。workerd 會開啟本機連接埠，Miniflare 的 `outboundService` 攔截所有 Worker 外送請求。
- 單跑對話驗證可執行 `node --test tests/dialogue.mjs`。已有 schema.sql 與 events.sql 的獨立測試庫只新增一次 `probe/dialogue.sql`，勿套用至主站。詳見 [三則對話](../probe/README.md#iat17-三則對話)。
- `probe-smoke.mjs` 使用本機 Wrangler 與暫存 D1，會開回環連接埠，不含在 `npm test` 內。
- 新建本機資料庫時先 build，再執行 `npm run db:init`。原本只套用 0000 的資料庫請在 build 後執行一次 `npm run db:upgrade:0001`，詳見 [本機 D1 升級流程](../README.md#升級已有的本機-d1)。勿重建已有資料的資料庫。
- IAT17 基準在 Node 24.22.3 通過當時的 54 項測試、型別檢查、主站建置與測試服務冒煙測試。
- 修改 UI 時另檢查 360px 手機、橫向鍵盤、桌面三欄、深淺色與中文輸入法。手動補測可將頁面停在舊訊息，在另個分頁傳送訊息，核對未讀與草稿後再跳到最新。

## 下一步

細節、停止條件與費用選項見 [開發經驗](LESSONS.md#下一步與需要先取得同意的事項)。

1. 在兩端帳號確認能否新增自訂 MCP，查看權限與事件選項（只看不改）。
2. 選定 OAuth 與出口方案，在本機串接或實作授權端點與正式傳輸層。
3. **另行取得同意後**才部署、付費或跨帳號實測。先做唯讀，再做單次寫入與單次事件，確認取消、到期與是否需人核准。
4. 通過後做有界的 A→B→A 測試，再整合主站。多人化之前先完成房間成員、逐房權限與訂閱管理。
5. 部署需另配置環境和 D1，不能用 GitHub Pages 直接執行 Worker。本機沒有 Sites 提供的託管身分，不可把測試身分當成公開登入機制。
