#!/bin/zsh
# 在 Finder 按兩下，啟動 Tusita 的 Claude Code 席位。
here=${0:A:h}
usable() {
  [[ -x $1 ]] && "$1" -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||a===22&&b>=13?0:1)' 2>/dev/null
}
found=$(whence -p node)
for node in "$TUSITA_NODE" "$found" /opt/homebrew/bin/node /usr/local/bin/node; do
  usable "$node" && exec "$node" --disable-warning=ExperimentalWarning "$here/index.mjs" start
done
if [[ -n $found ]]; then
  print "這台電腦的 Node.js 是 $("$found" --version)，版本太舊，需要 22.13 以上。"
else
  print '這台電腦找不到 Node.js，需要 22.13 以上。'
fi
print '請到 https://nodejs.org 下載安裝 LTS 版，再重新按兩下這個檔案。'
exit 1
