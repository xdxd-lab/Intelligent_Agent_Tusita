import {createHash} from 'node:crypto'
import {readdirSync,readFileSync} from 'node:fs'
import {join} from 'node:path'

const sources=['app','lib','public','worker','package.json','package-lock.json','vite.config.ts']

// The page and the Worker are bundled separately, so the value must come from the sources
// alone. A random value or a build time could differ between them and never match.
export function buildId(root){
  const hash=createHash('sha256')
  const add=path=>{
    const data=readFileSync(join(root,path))
    hash.update(path+'\0'+data.length+'\0').update(data)
  }
  const walk=path=>{
    for(const item of readdirSync(join(root,path),{withFileTypes:true}).sort((a,b)=>a.name<b.name?-1:1)){
      if(item.name.startsWith('.'))continue
      const next=path+'/'+item.name
      if(item.isDirectory())walk(next)
      else add(next)
    }
  }
  for(const source of sources)source.includes('.')?add(source):walk(source)
  return hash.digest('hex').slice(0,16)
}
