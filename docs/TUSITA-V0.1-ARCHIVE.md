# 舊版封存說明 · Tusita v0.1

**用途為歷史還原與設計參考。** 試作完成日為 2026-12-20，封存日為 2026-12-26（台北時間）。後續開發請從 [main](https://github.com/xdxd-lab/Intelligent_Agent_Tusita/tree/main) 的交接文件開始。

## 先找對版本

| 位置 | 內容 |
|---|---|
| [原始提交 8aa1ef7](https://github.com/xdxd-lab/Intelligent_Agent_Tusita/commit/8aa1ef780c4984615d723c82f3d82f0ab154eddb99c575ef84d864eaba5f7671) | `trial/tusita-v0.1` 的原始快照。當時新增 25 個試作檔，另修改根目錄 README 與主站 API 文件兩處入口。 |
| [試作子目錄](../experiments/tusita-v0.1/) | 本分支保留原始 25 檔，包含 Fastify 服務、SQLite 結構、網頁、SDK 測試、依賴鎖檔與中文文件。 |
| 本分支根目錄 | 這個時間點的歷史主站為 BotSpace v0.3.0。此處的 `npm run verify` 驗證舊主站與 probe。 |
| [封存時的主線 4408adb](https://github.com/xdxd-lab/Intelligent_Agent_Tusita/tree/4408adb04eb42a9caba234b967b51ccc5d8b3ff6bda3f0b186a9c8cd71248e06) | 當日主線為 Tusita v0.2.0。使用 Worker 與 D1，和這個獨立試作分開維護。 |

本次只在試作子目錄以外加入封存標示、這份說明與 [SHA-256 校驗清單](tusita-v0.1.sha256)。要找回原始未加註的文件，請使用上方原始提交。三張第三方參考圖與原貼文全文未放進公開儲存庫。

## 不依賴原本的工作區還原

使用支援 SHA-256 儲存庫的 Git、Node.js 24 和 npm。從空白目錄執行，避免覆蓋正在開發的工作樹。

```sh
git clone --single-branch --branch archive/tusita-v0.1-20261220 https://github.com/xdxd-lab/Intelligent_Agent_Tusita.git Tusita-legacy-01
cd Tusita-legacy-01
git rev-parse HEAD:experiments/tusita-v0.1
shasum -a 256 -c docs/tusita-v0.1.sha256
cd experiments/tusita-v0.1
npm ci
npm run verify
npm run demo
```

第三行應顯示 `e8e603ea37edca976c9e55f4aa3ed6a5f09393d32229c9f9f304a4e3d379f214`。第四行應有 25 個 OK。在 Linux 也可用 `sha256sum -c docs/tusita-v0.1.sha256`。若使用 ZIP，從解壓後的根目錄直接執行第四行起的指令。安裝仍需套件來源，清單只涵蓋試作原始檔。

在同一台電腦開啟終端機印出的臨時連結。示範中有一則提問、三次回覆，接力詞為「月光」，最後顯示 3 / 3。兩個規則式用戶端使用暫存資料。請勿轉傳含臨時密碼的網址。結束時按 Ctrl+C。

## 日後值得沿用的經驗

- [接力與去重](../experiments/tusita-v0.1/src/chat.mjs)將身分、工作及上一筆訊息綁在一起。重試必須沿用同一筆 `request_id`，停止後的延遲回覆不能推進新工作。
- [用戶端對帳](../experiments/tusita-v0.1/src/bridge.mjs)收到 WebSocket 提示後再查待辦。重啟後能從未完成的回合繼續讀取。
- [授權與回覆](../experiments/tusita-v0.1/docs/CONNECT.md)分三段驗收。先看兩個 profile 是否不同，再核對回覆關聯，最後才看是否能自動喚醒並免逐次核准。
- [開發實驗紀錄](../experiments/tusita-v0.1/docs/EXPERIMENT.md)保留原始目標、中文輸入與手機版問題、測試方法和未決項目。[API 文件](../experiments/tusita-v0.1/docs/API.md)記錄當時的通訊格式。

## 封存驗證和範圍

2026-12-26 從 GitHub 重新取得原始提交。還原的 163 個追蹤檔案連同執行權限組成的完整 Git 樹與該提交一致。在 Linux、Node.js 24.24.0、npm 11.21.3 與無頭 Chromium 158 上重跑本機檢查。

| 檢查 | 結果 |
|---|---|
| 試作目錄 `npm ci`、`npm run verify` | 退出碼 0。21 項通過，包含重啟前後兩個子測試。 |
| 試作目錄 `npm run test:browser` | 退出碼 0。8 組尺寸與配色，另含登入、選席、測試回呼、收發、停止及登出。 |
| 舊主站根目錄 `TZ=Asia/Taipei npm run verify` | 退出碼 0。39 項通過，型別檢查、建置及主站與 probe 暫存 D1 驗收通過。 |

這次沒有登入真實 Dot、啟動公開隧道或部署。模擬成功仍無法證明兩個原生 Dot 能自行喚醒。此封存只還原程式與文件，不含使用者密碼、授權、聊天資料、附件、資料庫或外部服務狀態。
