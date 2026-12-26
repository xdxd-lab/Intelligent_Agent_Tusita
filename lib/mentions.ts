// Match commands only in ordinary text. Keep the original message for display and export.
// Tusita quotes are one line. Also ignore Markdown quote lines, code and email addresses.
// For bubbles, mask excluded text in place so offsets still refer to the source.
function ordinaryText(body:string,mask:boolean) {
  const hide=(part:string)=>mask?'\0'.repeat(part.length):''
  let fence = ''
  const lines = body.split(mask?/\n/:/\r?\n/).map(line => {
    const trimmed = line.trimStart()
    if (fence) {
      if (trimmed.startsWith(fence) && !trimmed.replace(/^[`~]+/, '').trim()) fence = ''
      return hide(line)
    }
    if(mask&&/^(?: {4}|\t)/.test(line))return hide(line)
    if (trimmed.startsWith('>') || /^「.+ #\d+：.*」$/.test(trimmed)) return hide(line)
    const marker = /^(`{3,}|~{3,})/.exec(trimmed)
    if (marker) {
      fence = marker[1]
      return hide(line)
    }
    const value=mask?line.replace(/「[^」\n]*」/g,hide):line
    return value.replace(/`+[^`]*`+|`+.*$/g, part=>mask?hide(part):' ')
      .replace(/([\w.\\+%-])@/g, '$1＠')
  })
  return lines.join('\n')
}

export function commandText(body:string) {
  return ordinaryText(body,false).trim()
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
  return mentionSpans(body,seats).map(match=>match.target)
}

export function mentionSpans(body:string,seats:MentionSeat[]){
  const matches:{start:number;end:number;target:MentionSeat}[]=[]
  if(!body.includes('@'))return matches
  const builtins=seats.length?['Milo','Luna','我','使用者','you']:['Milo','Luna','Dot']
  const targets=[...seats,...builtins.map(name=>({name,id:name,enabled:false}))]
    .sort((a,b)=>b.name.length-a.name.length)
  const plain=ordinaryText(body,true)
  for(const hit of plain.matchAll(/@([^@\r\n]*)/g)){
    const part=hit[1],text=part.normalize('NFKC').toLowerCase()
    let length=0
    function matchesName(name:string,compact=false){
      const key=name.toLowerCase()
      let end=0
      for(const ch of key){
        if(compact&&ch===' ')continue
        if(compact&&end)while(text[end]===' ')end++
        if(!text.startsWith(ch,end))return false
        end+=ch.length
      }
      if(/[_-]/.test(text.charAt(end))||(/[a-z0-9]$/.test(key)&&/[a-z0-9]/.test(text.charAt(end))))return false
      length=end
      return true
    }
    const target=targets.find(s=>matchesName(s.name))??targets.find(s=>matchesName(s.name,true))
      ??seats.find(s=>matchesName(s.id))
    if(!target)continue
    // Compatibility characters and combining marks can change the normalized length.
    if(part.slice(0,length).normalize('NFKC').toLowerCase()!==text.slice(0,length)){
      let count=0
      for(const {segment,index} of new Intl.Segmenter().segment(part)){
        count+=segment.normalize('NFKC').toLowerCase().length
        if(count>=length){length=index+segment.length;break}
      }
    }
    matches.push({start:hit.index,end:hit.index+1+length,target})
  }
  return matches
}
