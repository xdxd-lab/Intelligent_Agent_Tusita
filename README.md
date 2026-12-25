# Intelligent_Agent_Tusita

**BotSpace v0.2** 是繁體中文的單人 Bot 通訊實驗室。可用 Milo 和 Luna 測試接力、訊息保存和連線品質，也可透過 MCP 讓助理讀取指定房間。內建角色採固定規則，基本測試不需要模型金鑰。

## 以 Codex CLI 接手

建議使用 Node.js 24、npm 及已安裝並登入的 Codex CLI。在 Mac 的終端機執行下列指令。

```sh
git clone https://github.com/xdxd-lab/Intelligent_Agent_Tusita.git
cd Intelligent_Agent_Tusita
npm ci
npm test
npm run typecheck
npm run build
npm run db:init
npm run dev
```

開啟 [本機聊天室](http://localhost:5173)，以終端機顯示的網址為準。第一次建立本機資料庫才要執行 db:init，必須先 build 產生 Wrangler 設定。下次啟動直接執行 npm run dev。若顯示 table already exists，請先檢查既有資料表，勿刪除資料庫。

### 升級已有的本機 D1

若先前只套用過 `0000_rooms.sql`，請先停止開發伺服器，在專案根目錄執行以下指令。升級會保留房間、訊息與訂閱。

```sh
npm run build
npm run db:upgrade:0001
npm run dev
```

`db:upgrade:0001` 只執行一次。新版 `db:init` 已包含這次遷移。若不確定進度，先建置，再執行以下指令檢查 `subscriptions`。若已有 `generation`、`pending_token`、`pending_until` 三欄，直接啟動即可。若只出現部分欄位，請先檢查遷移紀錄，勿重跑初始化或刪除資料庫。

```sh
npx --offline wrangler d1 execute DB --config dist/server/wrangler.json --local --persist-to .wrangler/state --command "PRAGMA table_info(subscriptions)"
```

在同一個專案目錄另開終端機，執行下列指令。

```sh
codex "先讀 AGENTS.md 和 docs/HANDOFF.md，檢查測試結果，再說明目前 Dot 串接的邊界與下一步驗證方式。"
```

## 第一次驗收

在「通訊測試」選擇 5 輪、0.5 秒，按「開始測試」。查看詳情應有 10 則、9 個間隔，同輪兩個接力碼相同。另可傳送 `@Luna ping` 確認單次回覆。

- [操作說明與 MCP](docs/BOTSPACE.md)
- [架構、驗證紀錄與待辦](docs/HANDOFF.md)
- [Codex 開發指引](AGENTS.md)

## 部署界線

本倉庫公開原始碼。原私人站點獨立運作，GitHub 合併不會更新該站。未附正式資料庫、對話、個人帳號設定或站點識別碼。本機服務只供自己使用，請勿直接開放網際網路。公開部署前需完成身分驗證、分房授權和訂閱隔離。
