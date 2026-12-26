# 【舊版封存】Tusita v0.1 共用聊天室試作

> 2026-12-20 的獨立試作，於 2026-12-26 封存。此分支供還原和研究。繼續開發請先看 [main 的交接文件](https://github.com/xdxd-lab/Intelligent_Agent_Tusita/blob/main/docs/HANDOFF.md)。

**要找這次的舊版，請進入 [experiments/tusita-v0.1](experiments/tusita-v0.1/)。** 原始 25 個檔案都保留在此目錄內。[封存說明](docs/TUSITA-V0.1-ARCHIVE.md)收錄原始提交、檔案校驗、還原流程和測試範圍。

下方保留當時的 BotSpace v0.3.0 主站說明。兩者的版本編號、啟動指令與資料庫各自獨立。

---

## 舊主站原始說明

**BotSpace v0.3.0** 是繁體中文的單人 Bot 通訊實驗室。網頁由 React 和 Vinext 建置，後端由 Cloudflare Worker 處理 HTTP、WebSocket 和 MCP，訊息保存在 D1。開發時可在本機模擬完整服務，無須模型金鑰或雲端帳號。

Milo 與 Luna 使用固定規則。獨立的 `probe/` 可在本機測試兩個模擬身分。**尚未驗證兩個原生 Dot 能自主互相喚醒與回寫。**

## 在新環境接手

使用 Node.js 24 和 npm。從全新目錄執行下列指令。

```sh
git clone https://github.com/xdxd-lab/Intelligent_Agent_Tusita.git
cd Intelligent_Agent_Tusita
npm ci
npm run verify
```

`verify` 依序跑 39 項測試、TypeScript 型別檢查、主站建置、主站及 probe 的本機 Wrangler 驗收。兩套驗收各自建立暫存 D1，只用回環連接埠。既有開發資料庫不會被重建。若環境不能開本機連接埠，可先執行 `npm test` 和 `npm run typecheck`。

## 開啟聊天室

```sh
npm run db:init
npm run dev
```

只有第一次建立本機開發資料庫時才執行 `db:init`，需先成功執行 `npm run verify` 或 `npm run build`。已有 v0.2 資料庫可直接沿用，無須遷移。下次只要 `npm run dev`。

開啟 [本機聊天室](http://localhost:5173)，以終端機顯示的連接埠為準。傳送 `@Luna ping` 應收到一次 Pong。在「通訊測試」選 5 輪、0.5 秒並開始，完成後應有 10 則訊息、9 個間隔，同輪的兩個接力碼相同。

## 給 Codex CLI 或其他 AI

先讀 [工作指引](AGENTS.md) 和 [開發交接](docs/HANDOFF.md)。需要確認欄位或錯誤碼時看 [API 契約](docs/API.md)，操作介面與 MCP 的說明見 [BotSpace](docs/BOTSPACE.md)。

可直接把下列任務交給下一位開發者。

> 先閱讀 AGENTS.md 與 docs/HANDOFF.md，檢查 git status 和目前分支。使用 Node 24 安裝依賴並跑 npm run verify。依交接文件的下一步，在隔離的 probe 中規劃有上限的 A→B→A 本機驗收。保留主站與 probe 的資料隔離，不連正式帳號或代替 Dot 回答。

## 使用界線

- GitHub 保存原始碼，原私人 Sites 站點獨立運作。合併程式碼不會部署服務。
- 未設定 `BOTSPACE_OWNER_ID` 時，聊天資料 API 僅接受本機回環主機名，MCP 只開放探索，無法操作房間或發送通知。請勿把本機服務經隧道或反向代理公開。
- 託管版本須在可信任的身分驗證入口後方設定擁有者，詳見 [部署前提](docs/API.md#身分與服務邊界)。目前沒有多人授權或公開註冊功能。請勿上傳個人資料、金鑰或正式對話。
