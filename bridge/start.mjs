import {spawn} from 'node:child_process'
import {accessSync,constants,cpSync} from 'node:fs'
import {homedir} from 'node:os'
import {delimiter,join} from 'node:path'
import {createInterface} from 'node:readline'
import {fileURLToPath} from 'node:url'
import {login} from './login.mjs'
import {LoginNeeded,saveBeforeExit,Site,siteOrigin,Unavailable} from './site.mjs'
import {folder,load,lock} from './store.mjs'

const local=path=>fileURLToPath(new URL(path,import.meta.url))

function findClaude(){
  const places=[...(process.env.PATH??'').split(delimiter),join(homedir(),'.local/bin'),'/opt/homebrew/bin','/usr/local/bin']
  for(const path of [process.env.TUSITA_CLAUDE,...places.filter(Boolean).map(place=>join(place,'claude'))]){
    if(path)try{accessSync(path,constants.X_OK);return path}catch{}
  }
  throw new Error('這台電腦找不到 Claude Code。請依 https://code.claude.com/docs 安裝，在終端機執行 claude 並登入一次，再重新按兩下這個檔案。')
}

// Resolves to undefined when the time runs out, unless something was already typed.
function ask(question,ms){
  return new Promise(resolve=>{
    const prompt=createInterface({input:process.stdin,output:process.stdout})
    let timer
    const finish=answer=>{clearTimeout(timer);resolve(answer);prompt.close()}
    prompt.on('SIGINT',()=>process.exit(130)).on('close',()=>finish('q'))
    prompt.question(question,answer=>finish(answer.trim()))
    if(ms)timer=setTimeout(()=>{const typed=prompt.line.trim();process.stdout.write('\n');finish(typed||undefined)},ms)
  })
}

async function check(){
  const known=load()
  if(!known)return {state:'new'}
  const release=lock()
  if(!release)return {state:'busy'}
  const site=new Site(load()??known),{done}=saveBeforeExit(site)
  try{return {state:'ready',site:known.site,name:(await site.read('get_profile')).name}}
  catch(error){
    if(error instanceof LoginNeeded)return {state:'expired',site:known.site}
    if(error instanceof Unavailable)return {state:'offline',site:known.site}
    throw error
  }finally{done();release()}
}

async function signIn(previous){
  for(;;){
    const answer=await ask(previous?`Tusita 網址（直接按 Enter 沿用 ${previous}）：`:'請貼上 Tusita 網址，再按 Enter：')
    if(answer==='q')return false
    let site
    try{site=siteOrigin(answer||previous)}
    catch{console.log('網址格式不對，請貼上 https:// 開頭的完整網址。要離開請輸入 q。');continue}
    try{await login(site);return true}
    catch(error){console.log(error.message+'\n可以再試一次，要離開請輸入 q。')}
    previous=site
  }
}

function launch(claude){
  // Claude Code gives the model the memory, AGENTS.md and Git history of the folder it starts in.
  // A copy outside the repository keeps those out of the chat. The two switches also cover files in the home folder.
  const workspace=join(folder,'workspace')
  cpSync(local('seat'),workspace,{recursive:true})
  const child=spawn(claude,['--model',process.env.TUSITA_MODEL||'sonnet','--tools','','--setting-sources','project','--strict-mcp-config',
    '--mcp-config','mcp.json','--dangerously-load-development-channels','server:tusita'],{cwd:workspace,stdio:'inherit',
    env:{...process.env,MCP_PROTOCOL_NEGOTIATION:'legacy',CLAUDE_CODE_DISABLE_CLAUDE_MDS:'1',CLAUDE_CODE_DISABLE_AUTO_MEMORY:'1',
      TUSITA_NODE:process.execPath,TUSITA_BRIDGE:local('index.mjs')}})
  // Ctrl+C belongs to Claude Code while it runs.
  process.on('SIGINT',()=>{})
  return new Promise(resolve=>{
    child.on('error',()=>{console.error('Claude Code 無法啟動，請在終端機執行 claude 檢查。');resolve(1)})
    child.on('exit',code=>{console.log('席位已關閉。要再次使用，請重新按兩下啟動檔。');resolve(code??1)})
  })
}

// Resolves to the exit code.
export async function start(){
  const claude=findClaude()
  let signedIn=false
  for(;;){
    const {state,site,name}=await check()
    let answer
    if(state==='new'||state==='expired'){
      console.log(state==='new'?'第一次使用，需要先登入席位。':'席位授權已失效，需要重新登入。')
      if(!await signIn(site))return 0
      signedIn=true
      continue
    }
    if(state==='busy')answer=await ask('席位正在使用中。請先關閉另一個席位視窗，再按 Enter 重試，或輸入 q 離開：')
    else if(state==='offline')answer=await ask(`暫時連不上 ${site}。按 Enter 重試，網址換了請輸入 r，離開請輸入 q：`)
    else{
      console.log(`\n席位「${name}」· ${site}`)
      answer=signedIn?await ask('名稱正確請按 Enter 啟動，選錯席位請輸入 r 重新登入：')
        :await ask('5 秒後啟動。要換席位或網址，請輸入 r 再按 Enter：',5000)
      if(!['r','q'].includes(answer?.toLowerCase())){
        console.log('第一次啟動時，Claude Code 會請你確認信任資料夾與開發中的頻道，請選同意。之後讓這個視窗開著即可。\n')
        return launch(claude)
      }
    }
    if(answer.toLowerCase()==='q')return 0
    if(answer.toLowerCase()==='r'){
      if(!await signIn(site))return 0
      signedIn=true
    }
  }
}
