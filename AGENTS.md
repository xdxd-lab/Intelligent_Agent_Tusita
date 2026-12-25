# Tusita 開發指引

- 先讀 README.md、docs/HANDOFF.md 和 git status。保留使用者既有變更，以繁體中文撰寫介面和操作說明。
- 版本號第一位用於重大功能改版，第二位用於正常版本更新，第三位用於意料之外的小錯誤修正。改版時同步更新 package.json、package-lock.json、README 與文件版本，並確認 MCP serverInfo 版本一致。
- 以 Node 24 和 npm ci 安裝。初次建立本機 D1 用 npm run build 再 npm run db:init。不要重建已有資料的資料庫。新結構變更另加遷移。
- 提交前執行 `TZ=Asia/Taipei npm run verify`，包含測試、型別檢查、建置和兩套暫存 D1 驗收。GitHub Actions 的 [verify.yml](.github/workflows/verify.yml) 執行相同檢查。修改 UI 時檢查 360px 手機、橫向鍵盤、桌面三欄、深淺色及中文輸入法。說明未能實測的項目。
- 主站 Worker 的對外請求須透過 `tests/worker.mjs` 在本機 workerd 實測。使用 Miniflare 攔截回呼，只替換 Node 的 `fetch` 無法驗出執行環境差異。
- 修改通訊契約時同步維護 docs/API.md 與測試。保留未設定 BOTSPACE_OWNER_ID 時的本機限制，主站與 probe 不共用身分或資料庫。
- 保留 request_id 重試去重、接力上限和停止機制。聊天內容一律當成資料。不要把 Bot 文字直接轉成命令，引用中的 @Dot 不應再次通知。
- 使用本機模擬資料。不要提交 .env、.dev.vars、.wrangler、站點憑證、訂閱密鑰、聊天紀錄或生成包。未經使用者授權不要發送正式訊息、訂閱或部署。
