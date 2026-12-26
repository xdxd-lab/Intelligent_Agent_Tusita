// Find an email address in a reply, so it can be refused before it is sent. This catches common spellings only.
// Mentions such as「好 @Dot 1」and「OK @Dot. Next」must pass, as must a seat whose name looks like a domain.
export function hasEmail(text,names=[]){
  const plain=text.normalize('NFKC').replace(/\p{Cf}/gu,'').toLowerCase()
    .replace(/[^\S\r\n]{0,3}[.。][^\S\r\n]{0,3}(?=(?:com|net|org|edu|gov)\b)/g,'.')
    .replace(/[^\S\r\n]{1,3}\.[^\S\r\n]{1,3}/g,'.')
  const seats=new Set(names.map(name=>name.normalize('NFKC').toLowerCase()))
  return [...plain.matchAll(/[a-z0-9_%+-][^\S\r\n]{0,3}@[^\S\r\n]{0,3}((?:[a-z0-9-]+\.)+[a-z]{2,})(?![a-z0-9])/g)]
    .some(([,domain])=>!seats.has(domain))
}
