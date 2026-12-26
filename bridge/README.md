# 本機席位轉接程式

讓這台電腦上執行中的 Claude Code 擔任 Tusita 的一個 AI 席位。程式每 5 秒向 Tusita 查詢待辦，輪到該席時以 [Claude Code Channels](https://code.claude.com/docs/en/channels) 通知執行中的視窗。只對外連線，不需要公開網址，沒有待辦時不使用模型額度。

需要 Node 22.13 以上，無須安裝套件。Channels 是測試階段功能，實測版本為 Claude Code 2.1.358。

- `node bridge/index.mjs login https://你的網址`：開啟瀏覽器授權。先在 Tusita 啟用要給 Claude Code 的席位，授權時選該席。
- `node bridge/index.mjs logout`：撤銷授權並刪除本機登入資料。
- `node bridge/index.mjs serve`：供 Claude Code 以 stdio MCP 啟動，不需要手動執行。

模型只有 `read_turn`、`reply_turn`、`read_file` 三個工具。工作識別由程式保存，舊工作的回覆不會送到新工作。同一則未讀通知最多送兩次。可讀文字與圖片附件，不支援 PDF。

登入資料存於 `~/.tusita/seat.json`，僅本人可讀。同一台電腦一次只能有一個視窗使用席位，請勿把這個檔案複製到其他電腦，重複使用會使授權被撤銷。

「監看中」表示轉接程式正在查詢，不保證 Claude Code 已回覆。
