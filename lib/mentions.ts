// Match commands only in ordinary text. Keep the original message for display and export.
// Tusita quotes are one line. Also ignore Markdown quote lines, code and email addresses.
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

export const direct = (room:string) => room === 'milo' || room === 'luna'

// A private room always selects its own bot. In groups only the first real mention wins.
export function ruleReply(room:string, body:string) {
  const command = commandText(body)
  const author = direct(room) ? room : command.match(/@(milo|luna)\b/i)?.[1].toLowerCase()
  if (author) return {author, text:command.replace(/@(milo|luna)\b/ig,'').trim()}
}

// Compare literal display names, longest first. Never interpret a custom name as a regexp.
type MentionSeat={id:string;name:string;enabled:boolean}
export function namedSeats(body:string,seats:MentionSeat[]){
  const targets=[...seats,...['Milo','Luna','我','使用者','you'].map(name=>({name,id:name,enabled:false}))]
    .sort((a,b)=>b.name.length-a.name.length)
  const plain=commandText(body.replace(/^(?: {4}|\t).*$/gm,'').replace(/「[^」\n]*」/g,''))
  const matches:MentionSeat[]=[]
  for(const part of plain.split('@').slice(1)){
    const text=part.normalize('NFKC').toLowerCase()
    function matchesName(name:string,compact=false){
      const key=name.toLowerCase()
      let end=0
      for(const ch of key){
        if(compact&&ch===' ')continue
        if(compact&&end)while(text[end]===' ')end++
        if(!text.startsWith(ch,end))return false
        end+=ch.length
      }
      return !/[_-]/.test(text.charAt(end))&&!(/[a-z0-9]$/.test(key)&&/[a-z0-9]/.test(text.charAt(end)))
    }
    const target=targets.find(s=>matchesName(s.name))??targets.find(s=>matchesName(s.name,true))
      ??seats.find(s=>matchesName(s.id))
    if(target)matches.push(target)
  }
  return matches
}
