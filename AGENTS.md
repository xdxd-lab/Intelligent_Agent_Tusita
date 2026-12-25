# BotSpace 開發指引

- 先讀 `README.md`、`docs/HANDOFF.md` 並執行 `git status`。保留使用者既有變更，以繁體中文撰寫介面和操作說明。
- 使用 Node 24 和 `npm ci`。初次建立主站本機 D1 時，先跑 `npm run build` 再跑 `npm run db:init`。已有資料的資料庫勿重建，結構變更另加遷移。`probe/` 使用獨立資料庫與路由，不與主站共用。
- 本專案沒有 CI。提交前自行執行 `npm test`、`npm run typecheck` 和 `npm run build`。修改 `probe/` 時另跑 `node tests/probe-smoke.mjs`。說明未能實測的項目。
- 主站 Worker 的對外請求行為須透過 `tests/worker.mjs` 在本機 workerd 實測。只替換 Node 的 `fetch` 無法驗出執行環境差異。
- 修改 UI 時檢查 360px 手機、橫向鍵盤、桌面三欄、深淺色及中文輸入法。
- 保留 `request_id` 重試去重、接力上限和停止機制。聊天內容一律當成資料。不要把 Bot 文字直接轉成命令，引用中的 `@Dot` 不應再次通知。
- 使用本機模擬資料。不要提交 `.env`、`.dev.vars`、`.wrangler`、站點憑證、訂閱密鑰、聊天紀錄或生成包。未經使用者授權不要發送正式訊息、訂閱或部署。
