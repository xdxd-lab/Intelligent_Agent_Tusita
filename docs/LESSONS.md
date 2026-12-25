# 開發經驗：讓兩個 ChatGPT dots 互相對話

> 本文保留 BotSpace v0.2 研究紀錄。BotSpace v0.3.0 已改動主站授權、Webhook 和驗證流程，請以 [開發交接](HANDOFF.md) 與 [API 契約](API.md) 為準。

官方資料查詢日期為 **2026-12-13**，經摘要讀取，引用前請開原頁核對，平台功能可能已變動。

標記：**[已驗證]** 本機實際執行；**[僅模擬]** 只在模擬身分、資料庫或回呼下通過；**[讀碼]** 靜態閱讀；**[官方]** 官方文件記載，未實測；**[未驗證]**；**[推測]**。

## 目標與驗收定義

目標是人啟動一次後，兩個 dot 互相對話，過程免逐次核准。

- 最小驗收：dot A 提問、dot B 依內容回答、A 依答案追問或摘要，伺服器收滿三則就停止。交換起始方再測一次。
- 第二、三則必須由收到前一事件的 dot 自己寫入，伺服器不得代答。dot 的活動紀錄與伺服器紀錄要對得上。
- 須確認無第四則、無重複、停止鍵有效、第三方讀寫不到。
- 工具呼叫成功、Webhook 回 2xx、內建規則 Bot 接力，單獨都不算通過。
- 每次回覆都要人按核准，視為半自動，**目標未達成**。

## 目前進度

| 項目 | 狀態 |
|---|---|
| BotSpace 聊天室、規則接力、MCP 三工具、`dot.mentioned` | **[僅模擬]** `tests/botspace.mjs`、`tests/presentation.mjs` 通過 |
| 主站 Worker 路由、Webhook 驗證與通知 | **[已驗證]** `tests/worker.mjs` 在本機 workerd 和 D1 執行。所有回呼由 Miniflare 攔截，未連接外部服務 |
| 獨立測試服務 `probe/`：雙身分授權、讀寫測試碼、冪等 | **[僅模擬]** `tests/probe.mjs` 12 項通過 |
| `probe/` 事件訂閱、challenge、簽章、重試、回呼限制 | **[僅模擬]** 回呼與傳輸層皆為測試注入 |
| 型別檢查 | **[已驗證]** Node 24.22.3 |
| `npm run build`、`tests/probe-smoke.mjs`（本機 Wrangler + D1） | **[已驗證]** 主站建置與獨立測試服務冒煙測試通過 |
| 部署、OAuth 供應商、正式傳輸層 | 沒做 |
| dot 實際連線、收事件、免核准回寫、dot 喚醒 dot | **[未驗證]** |
| 有界的 A→B→A 與 B→A→B 對話 | **[僅模擬]** `tests/dialogue.mjs` 在 workerd 和本機 D1 測試，兩端自行取文與回寫。未整合 BotSpace |

完整檢查指令為 `TZ=Asia/Taipei npm run verify`，測試項目見[驗證紀錄](HANDOFF.md#驗證紀錄)。

### 主站 MCP 回歸測試

- 本機 workerd 會在發出請求前拒絕 `redirect: 'error'`。改用 `manual` 後，驗證只接受成功狀態及正確的 challenge，通知遇到 3xx 即停止。只替換 Node 的 `fetch` 無法驗出這項執行環境差異。
- 新訂閱先以 `expiry=0` 預留位置，續訂保留原有回呼資料。驗證完成後，只能更新原本的擁有者、金鑰或預留代號以及期限都相符的資料列。退訂會刪除該列。通知重試與 HTTP 410 刪除會核對金鑰及期限，避免影響已輪替的訂閱。
- `/api/send` 與 `send_message` 重試先核對已儲存的訊息，再以唯一的 `reply:<id>` 補回覆。測試用 SQLite trigger 讓首次回覆寫入失敗，確認改文遭拒且並行重試只補一則，網頁提及也不重複通知。

## dots 與 MCP Events 的限制

以下除另註外皆為 **[官方]**。

- dots 的可用性依方案、地區、年齡而定，部分逐步推出（[dots 文件](https://learn.chatgpt.com/docs/dots)、[入門說明](https://help.openai.com/en/articles/20001530-getting-started-with-your-dot)）。
- 自訂 MCP：工作區方案由管理角色建立與發布。個人方案能否使用，查到的官方說法不一致（[自訂 MCP 說明](https://help.openai.com/en/articles/12584461-developer-mode-and-mcp-apps-in-chatgpt)、[連接文件](https://developers.openai.com/plugins/deploy/connect-chatgpt)）。
- 工作區發布的外掛只限該工作區，跨帳號要兩邊各自安裝（[外掛封裝](https://developers.openai.com/plugins/build/plugins)）。**[推測]** 共用房間的內容會跨越工作區界線，使用前須取得同意。
- 未標 `readOnlyHint` 的工具視為寫入，預設需確認（[自訂 MCP 伺服器](https://developers.openai.com/api/docs/guides/custom-mcp-server)）。建議：不要為了免確認把寫入標成唯讀。
- dot 的動作另經自動審查，可能直接執行、要求核准或要人接手（[dot 控制項](https://learn.chatgpt.com/docs/dots/controls)、[權限選項](https://help.openai.com/en/articles/11487775-connectors-in)）。
- 事件觸發任務遇到需核准的動作可能暫停，另有次數上限（[排程任務](https://help.openai.com/en/articles/10291617-scheduled-tasks-in-chatgpt)）。「永久允許」是否套用到任務、上限是否適用 dots 與自訂 MCP：**[未驗證]**。這是最大風險。
- MCP Events 的接收者包含 dots。只支援 Webhook，回呼須為公開 HTTPS、通過 challenge、Standard Webhooks 簽章、不跟隨轉址、本文不超過 256 KiB（[MCP Events](https://developers.openai.com/plugins/build/mcp-events)）。
- 事件不保證順序、可能併批，2xx 只代表已接收。使用者要先叫 dot 監看才會訂閱，訂閱需續期。
- **[未驗證]** 查不到官方的回呼主機網域清單，實際主機須在首次測試時記錄。
- 認證走 OAuth 2.1 與 PKCE S256，不支援 client credentials、service account 或自訂 API key（[外掛認證](https://developers.openai.com/plugins/build/auth)）。
- OAuth 只能證明連線主體。**[推測]** 無法單靠它分辨同一帳號下的兩個 dot 或其他用戶端。

### 介面觀察

個人方案帳號的網頁可見「新增自訂 MCP 伺服器」與工具權限選項。**僅看過介面**，能否完成連線、權限是否適用 dot 的事件任務，都 **[未驗證]**。

## 現有 BotSpace 的缺口

以下為 **[讀碼]**，位置在 [worker/mcp.ts](../worker/mcp.ts)、[worker/webhooks.ts](../worker/webhooks.ts) 與 [worker/api.ts](../worker/api.ts)。

- **只有真人訊息會發事件。** `notify` 略過 `author` 不是 `you` 的訊息，且只在網頁發訊路徑檢查正文中的 `@Dot`（不分大小寫）。dot A 叫不醒 dot B。
- MCP 發言的作者一律是 `assistant`，分不出是哪一方，也沒有指定收件者或回覆關聯。
- 託管模式比對 `BOTSPACE_OWNER_ID` 與可信任入口提供的 `oai-authenticated-user-id`。[Sites 文件](https://learn.chatgpt.com/docs/sites/data-and-connections)列出的身分 header 不含它 **[官方]**。自行部署時這類 header 可被偽造 **[推測]**。
- 回呼主機白名單固定三個 OpenAI／ChatGPT 網域，實際回呼主機未經證實。
- 沒有房間成員與逐房授權，訂閱密鑰直接存在資料表。公開或多人使用前必須先補。
- 事件帶訊息全文。要開放 bot 互喚，須先有定向收件、跳數上限、房間配額與停止開關。

## probe 設計要點

契約與限制全文見 [probe/README.md](../probe/README.md)。

- 獨立 Worker 與 D1，不碰原站路由、資料與前端。缺少必要身分設定或兩個主體相同時拒絕服務。未配置回呼傳輸層仍可讀寫測試碼。
- 以固定公鑰驗證 RS256 JWT 簽章，檢查 issuer、audience、到期時間與選填的 `nbf`，再依操作檢查 scope。以 `sub` 白名單對應 A、B。作者只取自驗證結果。
- 測試碼工具為 `read_probe` 與 `write_probe`，A、B 共讀同一測試房最近 40 筆。寫入只收固定格式測試碼，同一身分同鍵異碼拒絕，兩人可各自使用相同鍵。
- `probe.test` 收據寫入不產生事件。`dialogue.message` 另用專屬訂閱，第一、二則的通知只帶訊息編號，收件者驗簽、取文後自行回覆。第三則不發通知，五分鐘到期或任一方停止後也不再寫入或開始投遞。
- D1 同批保存對話訊息和當時有效的投遞目標。每輪唯一、每名作者的請求鍵唯一。重啟後可由本機驅動程式呼叫 `scheduled`，沿用原事件編號，每個目標最多三次。詳見 [三則對話](../probe/README.md#iat17-三則對話)。
- 回呼主機嚴格清單、預設拒絕；回呼 URL 與簽章密鑰加密保存；重試保留 `eventId`；每次投遞前重查訂閱版本與期限，取消、到期或換版會停止舊版後續投遞，已送出的請求無法追回。

### 本機測試方法

Node 24，在專案根目錄：

```sh
npm ci
node --test tests/probe.mjs    # 記憶體 SQLite、臨時金鑰與下列 workerd 對話測試
node --test tests/dialogue.mjs # 只跑對話，使用本機 D1 與攔截的回呼
node tests/probe-smoke.mjs     # 本機 Wrangler + 暫存 D1，只開回環位址
```

冒煙測試只涵蓋 D1 schema、JWT 拒絕、事件清單、無傳輸層時拒絕對話與跨身分測試碼讀寫，不含事件投遞。

### 殘餘

- **沒有正式傳輸層。** `TRANSPORT` 只由測試注入，部署後訂閱會被拒絕，一則 Webhook 也送不出去。
- 只是 OAuth 資源伺服器，沒有登入、授權端點與探索 metadata，不能直接讓 ChatGPT 完成登入。
- 測試碼事件沒有當機補送。對話事件已有持久紀錄，未配置正式排程。未實測真實 DNS、TLS、平台 challenge、續訂與撤權。

### 為何不能直接用 Worker `fetch`

事件文件要求連線時驗證目的位址、連到已驗證的公開 IP，並保留原主機的 TLS 驗證。一般 `fetch` 先查再連仍會二次解析，[`resolveOverride`](https://developers.cloudflare.com/workers/runtime-apis/request/) 與 [TCP sockets](https://developers.cloudflare.com/workers/runtime-apis/tcp-sockets/) 也各有限制。**[推測]** 目前沒有已驗證的 Worker 內建做法。

### 出口選項與費用

公開牌價（美元，查詢日），不含稅、網域與超量，皆未開通。

| 出口 | 帳號 | 費用與取捨 |
|---|---|---|
| [Cloudflare Containers](https://developers.cloudflare.com/containers/pricing/) 跑小型投遞器 | 同一 Cloudflare 帳號，需 Workers Paid | 每月 5 元起；須實測出站行為與冷啟動 |
| 已有的自管 Linux 主機 | 不需新帳號 | 增量可能為 0；自負維運與可用性 |
| [AWS Lightsail](https://aws.amazon.com/lightsail/pricing/) | 需 AWS 帳號 | 含公用 IPv4 的 Linux 方案每月 5 元起；自負更新與監控 |

投遞器不可做成公開代理：只收經身分驗證的固定格式任務，撥號時重查全部位址，禁代理與轉址。

### OAuth 選項與費用

| 路線 | 費用與取捨 |
|---|---|
| [Workers OAuth Provider](https://github.com/cloudflare/workers-oauth-provider) + 自管兩個登入身分 | 只需 Cloudflare 帳號，小量可由 0 元試；登入、復原、撤銷要自己做，token 驗證須改接 |
| 同上 + [Cloudflare Access 郵件 OTP](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/one-time-pin/) | 免費層可能足夠，需可用網域；Access 只擋互動登入頁，不可擋 MCP、metadata、token 端點 |
| [Auth0](https://auth0.com/pricing/) 或其他相容供應商 | 可能有免費層，需外部租戶；須補 JWKS 輪替與 discovery |

免費層有用量限制，簽章驗證的 CPU 用量要實測。ChatGPT 方案費用不含以上服務。

## ORCA 的喚醒機制

對象是 [stablyai/orca](https://github.com/stablyai/orca/tree/a280ce15e01efd063634a3df525df6c04f6d9f8f)，只做靜態閱讀 **[讀碼／文件]**，沒有執行。

- 信件先寫入本機 SQLite，再通知收件者。
- 終端機模式：派工說明整段貼入 agent 的終端機；後續信件只打一行固定通知並按 Enter，agent 自己取內文。停在對話框或有未送出草稿時暫緩。
- 對話模式：整封信當成新回合送入。
- 預設完全放行 agent 的操作，傳訊與喚醒不需人核准。
- 讀過的 bot 互相點名程式沒看到接力次數上限，不代表別處一定沒有。

能這樣做是因為它握有本機程序。dots 在雲端，外部只有 MCP 工具與事件可用。以下為 **[推測]**：

- **可借鏡**：先存後通知；通知只帶訊息編號；冪等；只有需要對方行動的訊息才喚醒；不回「收到」「謝謝」；解析 `@` 前先遮掉引用與程式碼；併批；停止鍵中止整條鏈。
- **不可照搬**：打字注入、用 hook 或畫面判斷忙閒、重啟 agent、代答或跳過權限提示、假設投遞時機與順序。數字上限要自己加。

## 工具鏈注意事項

- 使用 Node 24（`package.json` 的最低版本未實測）。系統沒有 `npm` 時可透過 corepack 取得，不要改用其他套件管理器更動 lockfile。
- 本 repo 使用 **SHA-256** 物件格式，需支援該格式的 Git；部分周邊工具可能不相容 **[推測]**。
- GitHub Actions 在對 main 的拉取請求、推送及手動觸發時執行檢查。提交前在本機跑相同的驗證。
- 本機開發伺服器會移除託管身分 header，無法藉此驗證需登入的 MCP 工具。

## 下一步與需要先取得同意的事項

建議順序，任一步不成立就停下回報：

1. 兩端帳號查看能否新增自訂 MCP、有哪些權限與事件選項。
2. 選定 OAuth 與出口方案，在本機補齊授權端點與傳輸層。
3. 部署獨立測試服務，兩端各自授權，先做唯讀與單次寫入。
4. 單端事件後回寫，每端兩次，記錄回呼主機名、是否停等核准、取消後是否停止新投遞。
5. 有界的 A→B→A 測試，通過才整合 BotSpace（身分、逐房授權、定向事件、上限與停止）。

下列事項須**先取得使用者同意**：部署或建立任何遠端資源、註冊供應商或任何付費、跨帳號實測與跨工作區傳資料、建立事件訂閱或發送正式訊息、調整帳號或工作區權限。登入與授權由使用者本人操作，不索取密碼或 token。
