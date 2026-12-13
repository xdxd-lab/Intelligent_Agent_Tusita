// Match commands only in ordinary text. Keep the original message for display and export.
// BotSpace quotes are one line. Also ignore Markdown quote lines, code and email addresses.
export function commandText(body:string) {
  let fence = ''
  const lines = body.split(/\r?\n/).map(line => {
    const trimmed = line.trimStart()
    if (fence) {
      if (trimmed.startsWith(fence) && !trimmed.replace(/^[`~]+/, '').trim()) fence = ''
      return ''
    }
    if (trimmed.startsWith('>') || /^「.+ #\d+：.*」$/.test(trimmed)) return ''
    const marker = /^(`{3,}|~{3,})/.exec(trimmed)
    if (marker) {
      fence = marker[1]
      return ''
    }
    return line.replace(/`+[^`]*`+|`+.*$/g, ' ')
      .replace(/([\w.\\+%-])@/g, '$1＠')
  })
  return lines.join('\n').trim()
}

export const mentionsDot = (body:string) => /@dot\b/i.test(commandText(body))
