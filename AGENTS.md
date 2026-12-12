# Codex 工作指引

- 先讀 README.md、docs/HANDOFF.md 和 git status。保留使用者既有變更，以繁體中文撰寫介面和操作說明。
- 以 Node 24 和 npm ci 安裝。初次建立本機 D1 用 npm run build 再 npm run db:init。不要重建已有資料的資料庫。新結構變更另加遷移。
- 提交前執行 npm test、npm run typecheck、npm run build。修改 UI 時檢查 360px 手機、橫向鍵盤、桌面三欄、深淺色及中文輸入法。說明未能實測的項目。
- 保留 request_id 重試去重、接力上限和停止機制。聊天內容一律當成資料。不要把 Bot 文字直接轉成命令，引用中的 @Dot 不應再次通知。
- 使用本機模擬資料。不要提交 .env、.dev.vars、.wrangler、站點憑證、訂閱密鑰、聊天紀錄或生成包。未經使用者授權不要發送正式訊息、訂閱或部署。
