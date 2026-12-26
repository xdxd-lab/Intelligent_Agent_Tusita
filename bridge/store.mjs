import {chmodSync,mkdirSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'

export const folder=process.env.TUSITA_HOME||join(homedir(),'.tusita')
const file=join(folder,'seat.json')

function prepare(){
  mkdirSync(folder,{recursive:true,mode:0o700})
  chmodSync(folder,0o700)
}
export function load(){
  try{return JSON.parse(readFileSync(file,'utf8'))}
  catch(error){if(error.code==='ENOENT')return;throw error}
}
export function save(credentials){
  prepare()
  const next=file+'.'+process.pid
  writeFileSync(next,JSON.stringify(credentials),{mode:0o600})
  renameSync(next,file)
}
export const forget=()=>rmSync(file,{force:true})

// Replaying a refresh token revokes the seat, so only one process may use the file.
// SQLite holds an operating system lock that a crash releases.
export function lock(){
  prepare()
  const db=new DatabaseSync(join(folder,'lock.db'))
  try{db.exec('BEGIN EXCLUSIVE')}
  catch(error){
    db.close()
    if(error.errcode===5)return
    throw error
  }
  return ()=>db.close()
}
