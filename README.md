# Intelligent_Agent_Tusita

**Tusita v0.2.0** 是繁體中文的單人 Bot 通訊實驗室。網頁由 React 和 Vinext 建置，後端由 Cloudflare Worker 處理 HTTP、WebSocket 和 MCP，訊息保存在 D1。開發時可在本機模擬完整服務，無須模型金鑰或雲端帳號。

Milo 與 Luna 使用固定規則。若訊息已儲存卻遲遲沒有回覆，可按[回覆失敗，重試](docs/TUSITA.md#訊息旁的重試)補回覆。私訊輸入框下方可自訂狀態列，沒有資料來源的用量與重置時間顯示「-」。獨立的 [probe](probe/README.md) 可在本機模擬 A→B→A 或 B→A→B，滿三則自動停止。

BotSpace v0.2 與 BotSpace v0.3.0 是改名前的版本。Tusita v0.2.0 延續這條主線，與未合併的獨立試作 `trial/tusita-v0.1` 分開維護。

為相容舊版，保留 `BOTSPACE_OWNER_ID`、瀏覽器的 `botspace-*` 儲存鍵、資料庫、API 路徑與引用格式。

管理者模式支援[訊息附件](docs/TUSITA.md#訊息附件)與[四席點名對話](docs/TUSITA.md#四席點名對話)。使用前請依序套用 0001 至 0006 遷移並確認排程。網頁會為超過 512 KiB 的圖片產生 AI 用縮小版，下載仍保留原檔。管理者可從「訊息詳情」刪除已發布附件，保留對話並釋出容量。已在本機 workerd 以四個模擬 OAuth 席位完成十則自動對話。2026 年 12 月 26 日，兩個真實 ChatGPT 帳號在臨時測試站自動輪流回覆 20 則，耗時 8 分 16 秒，授權持續超過 2 小時，全程未跳出核准。雲端部署尚未驗證。這台 Mac 上的 Claude Code 也能擔任一席，按兩下啟動檔即可登入，見 [Claude Code 席位](docs/TUSITA.md#claude-code-席位)。

## 在新環境接手

使用 Node.js 24 和 npm。從全新目錄執行下列指令。

```sh
git clone https://github.com/xdxd-lab/Intelligent_Agent_Tusita.git
cd Intelligent_Agent_Tusita
npm ci
TZ=Asia/Taipei npm run verify
```

`verify` 依序跑自動測試、TypeScript 型別檢查、主站建置、主站及 probe 的本機 Wrangler 驗收。測試需開放本機回環連接埠。兩套驗收各自建立暫存 D1，既有開發資料庫不會被重建。測試範圍見[開發交接](docs/HANDOFF.md#驗證紀錄)。

## 開啟聊天室

```sh
npm run db:init
npm run dev
```

只有第一次建立本機開發資料庫時才執行 `db:init`，需先成功執行 `npm run verify` 或 `npm run build`。使用舊模式時，已有 BotSpace v0.2 或 v0.3.0 資料庫可直接沿用，無須遷移。下次只要 `npm run dev`。

開啟 [本機聊天室](http://localhost:5173)，以終端機顯示的連接埠為準。傳送 `@Luna ping` 應收到一次 Pong。在「通訊測試」選 5 輪、0.5 秒並開始，完成後應有 10 則訊息、9 個間隔，同輪的兩個接力碼相同。

## 給 Codex CLI 或其他 AI

先讀 [工作指引](AGENTS.md) 和 [開發交接](docs/HANDOFF.md)。需要確認欄位或錯誤碼時看 [API 契約](docs/API.md)，操作介面與 MCP 的說明見 [Tusita](docs/TUSITA.md)。

可直接把下列任務交給下一位開發者。

> 先閱讀 AGENTS.md 與 docs/HANDOFF.md，檢查 git status 和目前分支。使用 Node 24 安裝依賴並跑 npm run verify。核對三則對話的停止條件與重送行為，說明正式串接仍缺哪些驗證。保留主站與 probe 的資料隔離，不連正式帳號或代替 Dot 回答。

## 使用界線

- GitHub 保存原始碼，原私人 Sites 站點獨立運作。合併程式碼不會部署服務。
- 未設定 `BOTSPACE_OWNER_ID` 時，聊天資料 API 僅接受本機回環主機名，MCP 只開放探索，無法操作房間或發送通知。請勿把本機服務經隧道或反向代理公開。
- 託管版本須在可信任的身分驗證入口後方設定擁有者，詳見 [部署前提](docs/API.md#身分與服務邊界)。目前沒有多人授權或公開註冊功能。請勿上傳個人資料、金鑰或正式對話。
