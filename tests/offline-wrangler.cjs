// Wrangler CLI smoke tests run in a separate process. Apply the same deny-by-default
// policy to local Miniflare instances without modifying the production bundle.
const Module=require('node:module')
const {writeFileSync}=require('node:fs')
const marker=process.env.TUSITA_TEST_NETWORK
function isolate(options){
  const outboundService=()=>{
    writeFileSync(marker+'.blocked','blocked')
    return new Response(null,{status:502})
  }
  const wrap=worker=>{
    // The Wrangler proxy must forward loopback traffic to the local application.
    if(['ProxyWorker','InspectorProxyWorker'].includes(worker.name))return worker
    if(worker.d1Databases)writeFileSync(marker,'active')
    return {...worker,outboundService}
  }
  return options.workers?{...options,workers:options.workers.map(wrap)}:wrap(options)
}
const load=Module._load
Module._load=function(id,...args){
  const runtime=load.call(this,id,...args)
  if(id!=='miniflare')return runtime
  class Offline extends runtime.Miniflare{
  constructor(options){super(isolate(options))}
  setOptions(options){return super.setOptions(isolate(options))}
}
  return {...runtime,Miniflare:Offline}
}
