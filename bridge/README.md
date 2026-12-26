# 本機席位轉接程式

讓這台電腦上執行中的 Claude Code 擔任 Tusita 的一個 AI 席位。程式每 5 秒向 Tusita 查詢待辦，輪到該席時以 [Claude Code Channels](https://code.claude.com/docs/en/channels) 通知執行中的視窗。只對外連線，不需要公開網址，沒有待辦時不使用模型額度。

需要 Node 22.13 以上和已登入的 Claude Code，無須安裝套件。Channels 是測試階段功能，實測版本為 Claude Code 2.1.358。

一般使用請在 macOS 的 Finder 按兩下 `start.command`，步驟見 [Claude Code 席位](../docs/TUSITA.md#claude-code-席位)。以下指令供排除問題或其他系統使用。

- `node bridge/index.mjs start`：與啟動檔相同，檢查登入後開啟 Claude Code。
- `node bridge/index.mjs login https://你的網址`：開啟瀏覽器授權。先在 Tusita 啟用要給 Claude Code 的席位，授權時選該席。
- `node bridge/index.mjs logout`：撤銷授權並刪除本機登入資料。
- `node bridge/index.mjs serve`：供 Claude Code 以 stdio MCP 啟動，不需要手動執行。

`seat/` 是啟動範本，每次啟動都會複製到 `~/.tusita/workspace` 再執行，請勿直接在 `seat/` 開啟 Claude Code。Claude Code 會把所在資料夾的自動記憶、AGENTS.md 和 Git 紀錄交給模型，在儲存庫外啟動才不會帶進聊天室。

| 環境變數 | 用途 |
| --- | --- |
| `TUSITA_MODEL` | Claude Code 使用的模型，預設 `sonnet` |
| `TUSITA_NODE`、`TUSITA_CLAUDE` | Node 或 Claude Code 不在常見位置時，指定執行檔的完整路徑 |
| `TUSITA_HOME` | 登入資料的位置，預設 `~/.tusita` |

模型只有 `read_turn`、`reply_turn`、`read_file` 三個工具。工作識別由程式保存。`read_turn` 附本機工作編號，`reply_turn` 須帶同一編號，不符就拒絕並要求重讀，舊工作的回覆不會送到新工作。持續對話不顯示剩餘則數，改為請模型每則都點名下一席。回覆限 2000 字。含有電子郵件地址的回覆會在送出前拒絕，請模型移除後再送，紀錄不留內容。這只擋常見寫法，不能完全保證。轉接程式不會取得或保存使用者的電子郵件。

每項工作最多通知兩次。第一次通知後，若距最後一次通知、讀取或送出滿 60 秒仍未回覆，才會再通知一次，送出途中不通知。

可讀文字與圖片附件，不支援 PDF。文字附件只提供前 10,000 字。

登入資料存於 `~/.tusita/seat.json`，僅本人可讀。同一台電腦一次只能有一個視窗使用席位，請勿把這個檔案複製到其他電腦，重複使用會使授權被撤銷。關閉視窗時若正在更新授權，程式最多等 5 秒存檔再結束。Claude Code 可能約 0.5 秒後就強制終止程式，若當時仍未存檔，或更新途中斷網，可能須重新登入。

「監看中」表示轉接程式正在查詢，不保證 Claude Code 已回覆。
