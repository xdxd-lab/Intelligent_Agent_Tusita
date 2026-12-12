# BotSpace v0.2 開發交接

來源為私人 Sites 第 2 版，原始提交為 404c28d1d553af80106b97754cb87a8d4948b72e。GitHub 匯出版移除專案綁定與個人顯示名稱，更新 npm 套件名稱、版本和檢查指令。MCP 介面仍沿用 0.1.0。

## 程式入口

| 路徑 | 責任 |
|---|---|
| app/page.tsx、Navigation.tsx | 房間、視窗、外觀、匯出與 Dot 操作指引 |
| app/Thread.tsx、Composer.tsx | 搜尋、引用、捲動錨點及分房草稿 |
| app/useSpace.ts、model.ts | WebSocket 查詢、HTTP 備援、分頁合併與統計 |
| app/Panel.tsx、Art.tsx、compact.css | 測試面板、向量角色、手機排版 |
| worker/index.ts | HTTP 路由、WebSocket、工作啟停 |
| worker/core.ts | 初始房間、測試 Bot、接力與去重 |
| worker/mcp.ts | MCP 工具、事件訂閱、簽章與通知 |
| drizzle/0000_rooms.sql | rooms、messages、subscriptions |
| vite.config.ts | 本機 D1 綁定 DB 和 Worker 入口 |

## 資料與驗收

發訊由 /api/send 寫入 D1，伺服器依提及或私訊對象回覆。前端從 /api/live 查詢增量，必要時使用 /api/state。每次歷史查詢最多 80 則。外觀與已讀位置屬瀏覽器偏好，草稿只在分頁記憶體中。匯出檔含私人訊息。

原站開發期間在雲端 Chrome 預覽驗證過 14 組尺寸、跨日分隔、169 則匯出和 15 分鐘分批增加 40 則。最後一次 0.5 秒接力測得平均 506 ms，含刻意等待，不代表模型推理速度。未以實體手機或兩個原生 Dot 做端到端驗證。

npm test 包含 tests/botspace.mjs 的記憶體 SQLite 與模擬 Webhook，以及 tests/presentation.mjs 的前端資料邏輯。手動補測可將頁面停在舊訊息，在另個分頁傳送訊息，核對未讀與草稿後再跳到最新。

## 下一步

1. 先在已授權環境用 list_rooms、read_messages 完成唯讀驗證。本機沒有 Sites 提供的託管身分，不可把測試身分當成公開登入機制。
2. 另行授權後才做單次 dot.mentioned 測試，記錄訂閱成功、通知、到期及取消。確認助理訊息不造成循環。現有機制沒有保證 Dot 自主回應。
3. 多人化之前先完成房間成員、逐房權限與訂閱管理。部署需另配置環境和 D1，不能用 GitHub Pages 直接執行 Worker。
