import {displaySeats} from './seatNames'
import { useMemo, useState, useEffect, useRef, useCallback } from 'react'
import { api,historyPage,applySnapshot,prependHistory,persist,stored,type Feed,type Seat,type Snapshot,type Room,type Msg,type Connection,type Notifier } from './model'
const fresh=(id:string):Feed=>({id,loaded:false,items:[],older:false})
const none:Msg[]=[]
export function useSpace(id:string,notify:Notifier){
  const [feed,setFeed]=useState<Feed>(()=>fresh(id))
  const [seats,setSeats]=useState<Seat[]>([])
  const [rooms,setRooms]=useState<Room[]>([])
  const [seen,setSeen]=useState<Record<string,number>>({})
  const [now,setNow]=useState(0)
  const [transport,setTransport]=useState<Connection>('連線中')
  const [mcpConfigured,setMcpConfigured]=useState(false)
  const [paging,setPaging]=useState(false)
  const refresh=useRef(()=>{})
  const abort=useRef<AbortController|null>(null)
  const log=useMemo(()=>feed.id===id?displaySeats(feed.items,seats):none,[feed,id,seats])
  const older=feed.id===id && feed.older
  const loaded=feed.id===id && feed.loaded
  const selected=rooms.find(r=>r.id===id)
  const running=!!selected&&selected.until_at>now
  useEffect(()=>{
    try {setSeen(JSON.parse(stored('seen')||'{}')||{})} catch {}
    function sync(e:StorageEvent){
      if(e.key!=='botspace-seen'||!e.newValue)return
      try{
        const data=JSON.parse(e.newValue)
        setSeen(prev=>{
          const next={...prev}
          for(const [key,value] of Object.entries(data)){
            if(typeof value==='number') next[key]=Math.max(prev[key]||0,value)
          }
          return next
        })
      }catch{}
    }
    addEventListener('storage',sync)
    return ()=>removeEventListener('storage',sync)
  },[])
  const markRead=useCallback((room:string,last:number)=>{
    if(!last)return
    setSeen(prev=>{
      if((prev[room]||0)>=last)return prev
      const next={...prev,[room]:last}
      persist('seen',JSON.stringify(next))
      return next
    })
  },[])
  useEffect(()=>{
    let disposed=false, last=0, socket:WebSocket|undefined,waiting=0, opened=false
    let active=false,seq=0,accepted=0,outgoing=0,fastUntil=0,reopenAt=0,failures=0,getting=0
    let alarm:ReturnType<typeof setTimeout>
    const controller=new AbortController()
    abort.current=controller
    setPaging(false)
    setFeed(fresh(id))
    setTransport('連線中')
    const receive=(v:Snapshot,n:number)=>{
      if(disposed||v.room!==id||n<accepted)return
      const newest=v.messages.at(-1)?.id||last
      if(newest<last)return
      accepted=n
      opened=true
      setTransport(socket?.readyState===1?'WebSocket':'HTTP')
      setNow(v.now)
      if(v.seats)setSeats(old=>JSON.stringify(old)===JSON.stringify(v.seats)?old:v.seats!)
      setMcpConfigured(v.mcpConfigured===true)
      setRooms(prev=>JSON.stringify(prev)===JSON.stringify(v.rooms)?prev:v.rooms)
      active=v.rooms.some(r=>r.until_at>v.now)
      last=newest
      setFeed(old=>applySnapshot(old,v))
    }
    const connect=()=>{
      if(disposed||socket||document.hidden||!opened||Date.now()<reopenAt)return
      try{
        const ws=new WebSocket((location.protocol==='https:'?'wss://':'ws://')+location.host+'/api/live')
        socket=ws
        ws.onopen=()=>{if(socket===ws)pull()}
        ws.onmessage=e=>{
          if(disposed||socket!==ws)return
          waiting=0
          try{receive(JSON.parse(e.data),outgoing);failures=0}catch{ws.close()}
        }
        ws.onclose=()=>{
          if(disposed||socket!==ws)return
          socket=undefined
          waiting=0
          reopenAt=Date.now()+Math.min(120000,4000*2**Math.min(5,failures++))
          void get()
        }
      }catch{reopenAt=Date.now()+60000}
    }
    async function get(force=false){
      if(disposed||(!force&&getting))return
      const n=++seq
      getting++
      try{
        const v=await api<Snapshot>('state?room='+encodeURIComponent(id)+(opened?'&after='+last:''),undefined,controller.signal)
        receive(v,n)
        connect()
      }catch{
        if(!disposed&&n>=accepted)setTransport('離線')
      }finally{getting--}
    }
    function pull(){
      if(disposed)return
      if(socket?.readyState!==1){void get();return}
      if(waiting&&Date.now()-waiting<4500)return
      if(waiting){socket.close();void get();return}
      waiting=Date.now()
      outgoing=++seq
      try{socket.send(JSON.stringify({room:id,after:last}))}catch{socket.close();void get()}
    }
    function cycle(){
      if(disposed)return
      if(!document.hidden)pull()
      alarm=setTimeout(cycle,active||Date.now()<fastUntil?430:2400)
    }
    function visible(){
      if(document.hidden)return
      pull()
      connect()
    }
    function offline(){setTransport('離線');socket?.close()}
    refresh.current=()=>{
      if(disposed)return
      fastUntil=Date.now()+3800
      void get(true)
      clearTimeout(alarm)
      alarm=setTimeout(cycle,390)
    }
    void get()
    alarm=setTimeout(cycle,1500)
    document.addEventListener('visibilitychange',visible)
    addEventListener('online',visible)
    addEventListener('offline',offline)
    return ()=>{
      disposed=true
      controller.abort()
      socket?.close()
      clearTimeout(alarm)
      document.removeEventListener('visibilitychange',visible)
      removeEventListener('online',visible)
      removeEventListener('offline',offline)
    }
  },[id])
  async function loadOlder(){
    const signal=abort.current?.signal
    if(!older||paging||!log.length||!signal)return
    setPaging(true)
    try{
      const page=await historyPage(id,log[0].id,signal)
      if(!signal.aborted)setFeed(prev=>prependHistory(prev,id,log[0].id,page))
    }catch(e){if(!signal.aborted)notify((e as Error).message,true)}
    finally{if(!signal.aborted)setPaging(false)}
  }
  return {log,seats,rooms,selected,now,mcpConfigured,seen,markRead,older,loaded,loadOlder,paging,running,transport,refresh}
}
export type Space=ReturnType<typeof useSpace>

export function usePing(){
  const [samples,setSamples]=useState<{at:number;ms:number}[]>([])
  const [measuring,setMeasuring]=useState(false)
  const [error,setError]=useState(false)
  const inFlight=useRef(false)
  const measure=useCallback(async()=>{
    if(inFlight.current)return
    inFlight.current=true
    setMeasuring(true)
    const start=performance.now()
    try{
      await api('ping')
      const elapsed=Math.max(1,Math.round(performance.now()-start))
      const sample={at:Date.now(),ms:elapsed}
      setSamples(p=>[...p.slice(-19),sample])
      setError(false)
    }catch{setError(true)}
    finally{inFlight.current=false;setMeasuring(false)}
  },[])
  useEffect(()=>{
    void measure()
    const i=setInterval(()=>{if(!document.hidden)void measure()},30000)
    const returned=()=>{if(!document.hidden)void measure()}
    addEventListener('online',returned)
    document.addEventListener('visibilitychange',returned)
    return ()=>{clearInterval(i);removeEventListener('online',returned);document.removeEventListener('visibilitychange',returned)}
  },[measure])
  return {samples,measuring,error,measure,ms:error?undefined:samples.at(-1)?.ms}
}
export type Ping=ReturnType<typeof usePing>
