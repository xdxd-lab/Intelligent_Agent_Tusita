# Tusita v0.2.0 開發交接

## 管理者登入與席位

預設仍用原模式。啟用前請依 [API 契約](API.md) 依序追加 0001 至 0008 遷移並設定一次性設定碼及登入開關。登入入口在 /admin，席位在「連線設定」啟用。網頁表單必須保留同源 Origin，授權碼回呼使用 no-referrer。測試只用暫存 D1 和攔截的回呼，禁止使用真實帳號。

執行 verify 後，另以 `node --test tests/oauth-browser.mjs` 驗證 Chromium 設定、登入、授權、兌換與登出。環境須提供 playwright-core 和 Chromium，可用 PLAYWRIGHT_MODULE、CHROMIUM_PATH 指定本機安裝位置。若要保留截圖，設定 TUSITA_SCREENSHOTS 指向儲存庫外的目錄。

### OAuth 持續授權

授權碼兌換一律核發更新權杖，即使只要求 chat.read 或 chat.read chat.reply。無需資料庫遷移。舊版只取得存取權杖的用戶端要重新授權一次。更新權杖每次使用後輪替，既有訂閱按授權家族判斷有效性，另依自己的期限續訂。

嚴格撤銷沒有寬限期。若伺服器已完成輪替但更新回應遺失，再用舊更新權杖重試會撤銷整個授權家族，該席須重新授權並確認訂閱。用戶端應將同一份授權的更新請求序列化，成功後立即一起保存新權杖。

tests/worker.mjs 在隔離的 workerd 內推進時間，第 45 分鐘續訂、第 59 分鐘開始對話、第 61 分鐘確認舊權杖失效，更新後繼續原工作並驗證續訂。回呼只使用本機攔截。

### 訊息附件

worker/attachments.ts 把原檔分為 384 KiB 區塊，每塊以 512 KiB 以內的 base64 文字儲存。縮小版另存一塊，編碼前最多 512 KiB。容量按原檔與縮小版的位元組總數計算，實際 D1 另有編碼及索引開銷。每次發布用同一筆 D1 batch 取得 claim、寫入訊息並依序綁定附件，對話與事件同批推進。未發布額度按席位合計，讀取權限按授權系列隔離。瀏覽器驗收與截圖沿用 tests/oauth-browser.mjs。

升級 0005 的站台請先套用 `drizzle/0006_image_previews.sql`，再換程式。0004 的站台要先追加 0005。保留原 D1、網址和環境設定，不需重設授權或訂閱。舊附件 preview_size 預設 0，不回填。原檔區塊 part 從 0 起，縮小版單獨放在 part = -1，與原檔在同一批次寫入、共用外鍵與權限。瀏覽器套用 EXIF 方向，Worker 依原檔標頭讀取編碼尺寸，驗證 JPEG 結構與長寬限制，不比對像素內容。tests/admin.mjs 覆蓋升級、額度、發布與清除，tests/oauth-browser.mjs 驗證真瀏覽器產圖與 MCP 讀取。

刪除已發布附件時，D1 同批標記刪除順序、清除檔名與類型並刪除內容區塊。容量統計排除已刪檔，保留附件編號與位置供重送比對。HTTP 和 WebSocket 每輪用 fileCursor 取得刪除紀錄，分頁會同步已載入的歷史訊息並關閉已刪圖片的預覽。測試涵蓋舊資料升級、管理者權限、MCP 重送與雙分頁更新。

本機 `wrangler dev` 帶 assets 時，`/cdn-cgi/handler/scheduled` 會回 500 且不進入程式，移除 assets 設定才會觸發。PM 已確認產物本身的 scheduled 正常。

### 自動對話

「持續」就是 total=100，不另設模式。100 則與 60 分鐘都由 worker/turns.ts 強制，畫面只負責說明。收件匣對持續對話附上 note，橋接轉述時略去剩餘則數，避免 AI 為了湊滿或收尾而改變對話。SQLite 不能直接改 CHECK，所以 0008 重建 dialogues 與參照它的 turn_outbox，既有對話、待送事件、索引與觸發器都保留。升級時先套用 0008 再換程式，舊程式也能使用新表。

worker/turns.ts 以 D1 批次同時保存收據、訊息、目前工作與待送事件。worker/events.ts 負責驗證與投遞。新增工作後立即投遞，排程與即送共用條件式租約，沒有開啟網頁也會補送。開發時在 tests/worker.mjs 模擬排程與外部回呼，正式環境需另確認每分鐘排程已生效。詳見 [席位事件](API.md#席位事件與背景重試)。

app/Dialogue.tsx 包含席位編輯與對話進度。輸入框和伺服器共用 lib/mentions.ts。管理者模式的聊天記錄以 turnStart 標出 AI 起始訊息，避免引用 Milo 或 Luna 時出現誤導的規則回覆重試。

### Claude Code 席位

bridge/start.command 只負責找到可用的 Node，流程都在 bridge/start.mjs。啟動前以 get_profile 確認授權與席位名稱，並依 seat.json 判斷是否需要登入。Claude Code 必須在儲存庫外的資料夾啟動，否則會帶入自動記憶、AGENTS.md 和 Git 紀錄。授權頁對 loopback 用戶端不預選席位，其他用戶端維持原流程。tests/bridge.mjs 以假的 claude 執行檔驗證啟動參數，不涵蓋真實的信任與頻道確認畫面。

### 換版提示

scripts/build-id.mjs 在建置時對 app、lib、public、worker、套件清單與 vite.config.ts 的內容取雜湊，由 vite.config.ts 同時寫入頁面與 Worker。兩邊分開打包，請勿改用亂數或建置時間，否則可能永遠不同而誤報。內容不變時重新建置，識別也不變。只改環境變數、遷移或文件不會觸發提示。新增會影響網站的來源目錄時，要加進該檔的清單。

/api/ping 回傳識別，頁面沿用既有的 30 秒量測比對，沒有新增輪詢。執行 verify 後，另以 `node --test tests/update-browser.mjs` 驗證提示、確認視窗與各尺寸畫面，環境變數同 tests/oauth-browser.mjs。

## 從這裡開始

這份交接適用於 Codex CLI、其他 AI 和人類維護者。以 GitHub main 的內容為準。先讀 [工作指引](../AGENTS.md)，確認工作樹與版本，再執行下列驗證。

```sh
git status --short --branch
git log -3 --oneline
node --version
npm ci
TZ=Asia/Taipei npm run verify
```

請使用 Node 24。此儲存庫使用 SHA-256 Git 物件，工具應能處理 64 位雜湊。安裝與啟動步驟見 [README](../README.md)，通訊格式與相容性見 [API 契約](API.md)，手動操作見 [Tusita](TUSITA.md)。

## 版本與目標

本版以 [PR #3](https://github.com/xdxd-lab/Intelligent_Agent_Tusita/pull/3) 的 BotSpace v0.3.0 為基準，整合回覆重試、依賴清理、隔離的三則對話和私訊狀態列。`trial/tusita-v0.1` 是未合併的獨立試作。

來源為私人 Sites 第 2 版，原始提交為 404c28d1d553af80106b97754cb87a8d4948b72e。GitHub 匯出版移除專案綁定與個人顯示名稱，更新 npm 套件名稱、版本和檢查指令。

- 使用者希望只啟動一次，讓兩個原生 Dot 自行對話，過程免逐次核准。**目前尚未達成。** Milo、Luna 是規則式 Bot。舊模式 MCP 發言只標示 assistant，不觸發 dot.mentioned。管理者模式已用四個模擬 OAuth 席位跑完十則接話，真實帳號仍待驗。
- [probe](../probe/README.md) 使用獨立 Worker、D1 與測試金鑰，模擬兩個 JWT 主體。兩端自行讀取與回寫，A→B→A 和 B→A→B 都在第三則停止。仍缺 OAuth 登入、正式傳輸層和真實 Dot 驗證。請保留與主站的隔離。
- [開發經驗](LESSONS.md) 保存前一版的平台研究和費用選項。內容有查詢日期，不能用來推定本次已完成整合。

## 本次變更與相容性

1. HTTP 和 MCP 都以唯一事件鍵處理並行重送。保留原 id 和 duplicate，僅首次寫入會排程通知。若規則 Bot 的回覆未寫入，重試會以唯一的 `reply:<id>` 補一則。HTTP 同鍵異文或異房回 409。MCP 依擁有者及房間去重，改文重用識別碼回工具錯誤。
2. WebSocket 和 HTTP 共用增量查詢，僅回傳所選房間的新增訊息，最多 80 則。新增 truncated 指示是否漏頁，避免剛好 80 則時誤清舊畫面。換頁後過期的歷史查詢不能插回新列表。
3. 接力每步在同一 D1 批次檢查 run、steps 及有效期限。更新後的瀏覽器送出 run，避免舊分頁誤停新工作。舊客戶端省略 run 的相容行為仍保留。
4. 未設定 `BOTSPACE_OWNER_ID` 的主站只供本機使用，MCP 僅能探索。託管時需有[可信任的身分驗證入口](API.md#身分與服務邊界)。這會影響依賴舊版標頭的自架客戶端，現有私人站點未更新。
5. Webhook 在回呼驗證期間被取消後不能復活，重試和 410 處理會比對原金鑰及期限。訂閱數量限制移至寫入條件。正文提及判斷排除常見引用、程式碼與電子郵件。事件 ID 採不可逆雜湊，請視為不透明字串。
6. 已移除未使用的元件、樣式和依賴，Miniflare 是本機測試的直接開發依賴。主站沿用現有 D1，無須遷移。若獨立測試庫已套用 schema.sql 和 events.sql，只需再套用一次 `probe/dialogue.sql`，勿用於主站。
7. Bot 名稱旁顯示用量，私訊狀態列可逐項設定、即時預覽並保存在瀏覽器。未取得模型、對話容量、用量及重置時間時顯示「-」，不讀取帳號用量。
8. [訊息旁的重試](TUSITA.md#訊息旁的重試)與輸入框的送達重試分開。前後端共用 `ruleReply`。以伺服器快照時間減去送出時間，滿 5 秒才檢查缺少的 `reply:<id>`。這段時間涵蓋兩次前景閒置查詢。回覆可能只是延遲，請保留原識別碼及後端去重。HTTP 收據只確認原訊息已寫入，重試後仍要等回覆出現在紀錄中。
9. 訊息依寫入順序追加，回覆一定在原訊息之後。僅在列表尾端與該房間最新編號一致時判斷。增量漏頁時捨棄斷點前的內容，再從目前首筆往前連續載入。不可用全域編號差距推斷漏頁。

## 長對話與輪詢

- 訊息工具列以透明度淡入，不讓每列建立位移合成層。保留實際列高供歷史分頁、搜尋及閱讀位置使用。
- HTTP 與 WebSocket 使用同一份 roomsVersion。伺服器依查詢當下的房名、最新訊息、接力、有效訂閱及到期狀態比對，未提供版本仍回完整清單。訂閱以房間彙總後左連接，沒有新增索引或遷移。
- 每次查詢繼續判斷接力頻率。畫面只在清單或訊息改變、接力到期、缺回覆滿五秒或跨日等狀態變化時更新時間。新分頁與切房重新取得清單，過期的並行回應不得覆蓋現有清單。

## 程式入口

| 路徑 | 責任 |
|---|---|
| app/page.tsx、Navigation.tsx | 房間、視窗、外觀、匯出與 Dot 操作指引 |
| app/Thread.tsx、Composer.tsx | 搜尋、引用、捲動錨點及分房草稿 |
| app/StatusLine.tsx、status.css | Bot 用量、私訊狀態列和設定。資料來源為 model.ts 的 botUsage |
| app/useSpace.ts、model.ts | WebSocket 查詢、HTTP 備援、分頁合併與統計 |
| app/Panel.tsx、Art.tsx、compact.css | 測試面板、向量角色、手機排版 |
| worker/index.ts、api.ts、input.ts | 框架入口、HTTP 與 WebSocket 路由、工作啟停及輸入檢查 |
| lib/mentions.ts | 前端與主站共用的提及規則 |
| worker/core.ts | 初始房間、測試 Bot、接力與去重 |
| worker/mcp.ts、webhooks.ts | MCP 工具、事件訂閱、簽章與通知 |
| drizzle/0000_rooms.sql | rooms、messages、subscriptions |
| vite.config.ts | 本機 D1 綁定 DB 和 Worker 入口 |
| probe/index.ts、auth.ts | 測試服務的 MCP 工具與 JWT 驗證 |
| probe/events.ts | 事件訂閱、challenge、簽章與投遞 |
| probe/dialogue.ts、dialogue.sql | 三則對話、私人收件匣、停止與持久投遞紀錄 |
| probe/schema.sql、events.sql、wrangler.jsonc | 獨立 D1 結構與僅供本機的設定 |

## 驗證紀錄

使用 Node 24 執行 `TZ=Asia/Taipei npm run verify`，涵蓋 101 項測試、型別檢查、建置及兩套冒煙測試。GitHub Actions 設定在 [verify.yml](../.github/workflows/verify.yml)，只要求讀取原始碼，沒有部署步驟。遠端執行情形請看 Actions 頁面。

| 驗證 | 覆蓋範圍 |
|---|---|
| tests/admin.mjs、tests/oauth.mjs、tests/seat-names.mjs | 管理者、授權、席位、同步省略與引用 |
| tests/api.mjs | HTTP 契約、同鍵並行、補回覆與通知去重、分頁與跨房跳號、過期停止、身分檢查 |
| tests/botspace.mjs，19 項 | 產品與版本一致性、接力過期及取代、MCP 補回覆、引用、模擬回呼、退訂競態與金鑰輪替 |
| tests/worker.mjs，8 項 | 本機 workerd 與 D1、擁有者、回呼、轉址、去重、接力與同源限制 |
| tests/presentation.mjs | 缺回覆與漏頁判斷、合併、統計、搜尋、引用、匯出、用量與狀態列偏好 |
| tests/probe.mjs，12 項 | 雙身分、簽章、收據、模擬傳輸與訂閱 |
| tests/dialogue.mjs，14 項 | 由 tests/probe.mjs 載入，測試三則停止、授權、並行、取消、到期與重啟續送 |
| npm run typecheck 和 npm run build | TypeScript 檢查、Vinext 和 Worker 建置 |
| tests/worker-smoke.mjs | 主站 Wrangler 和暫存 D1，HTTP 與 WebSocket 資料一致、重試、接力完成和停止 |
| tests/probe-smoke.mjs | 獨立 Wrangler 和暫存 D1，拒絕無效 JWT、事件清單、無傳輸層時拒絕啟動對話、A 寫入與 B 讀取 |

`npm test` 會開啟本機回環連接埠，Miniflare 攔截 workerd 的回呼。`npm run test:smoke` 需先建置，測試結束時清理兩個暫存資料庫。兩者都不需要開發用 `db:init`。若改動介面，另測 360px 手機、橫向鍵盤、桌面三欄、深淺色、中文組字及跨分頁草稿。外觀和已讀位置屬瀏覽器偏好，草稿只在分頁記憶體中，匯出檔含私人訊息。

額外的瀏覽器驗證使用已安裝的 Playwright 與 Chromium，先執行 `npm run build`。若套件不在搜尋路徑，可設定 `PLAYWRIGHT_MODULE` 指向套件，`CHROMIUM_PATH` 指向瀏覽器執行檔。可用 `TUSITA_SCREENSHOTS` 指定空白截圖目錄。

```sh
TUSITA_REPLY_BROWSER=1 node --test --test-name-pattern='browser repairs' tests/worker.mjs
```

`tests/reply-browser.mjs` 以本機 Wrangler 載入介面，走 HTTP 備援交給 Miniflare 中的主站 Worker。暫存 D1 觸發器略過回覆寫入，回呼全由 Miniflare 攔截。涵蓋重新整理、切房、離線、連按、再次失敗、雙分頁並行重試、通知次數、長訊息與桌機手機深淺色。此項不計入 verify。

BotSpace v0.3.0 另以無頭 Chromium 檢查 1440×900 淺色、1280×800 深色、360×760 深淺兩色和 800×360 深色。確認送訊、Pong 回覆、提及提示及中文組字事件，另檢查桌面開始與停止接力、本機模式說明和模擬橫向鍵盤縮至 218px 可視高度。這些是額外的瀏覽器驗證，未納入 verify，也未用實體手機或原生輸入法實測。

原私人站點曾驗證 14 組尺寸、169 則匯出與 15 分鐘分批新增 40 則。原站 0.5 秒接力平均 506 ms，時間含刻意等待。這些歷史數字不能當作 BotSpace v0.3.0 的效能保證。

## 下一步

**本機可重現**。執行 `node --test tests/dialogue.mjs`，核對第三則自動停止、第四則遭拒、事件重送去重、收件者限制及取消。詳見[三則對話](../probe/README.md#iat17-三則對話)。保留既有 write_probe 只保存收據且不觸發新事件的行為。

**需要真實環境才能驗證**。依[開發經驗](LESSONS.md#下一步與需要先取得同意的事項)確認兩端能否安裝自訂 MCP，再選定 OAuth 和傳輸出口。另獲同意後才能部署、付費、建立正式訂閱或跨帳號實測。先做唯讀、單次寫入及單次事件。事件回 2xx 仍須核對兩端的實際活動及伺服器紀錄，確認沒有逐次人工核准才算達標。

**正式使用前的缺口**。主站採單一擁有者，仍需房間成員、逐房授權、訂閱秘密加密與撤銷管理。背景作業使用 Worker waitUntil，缺少持久佇列及當機補送。GitHub Pages 不能直接執行 Worker 或 D1。
