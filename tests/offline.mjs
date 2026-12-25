import assert from 'node:assert/strict'
import {test} from 'node:test'
import {Miniflare} from 'miniflare'

// Runtime subrequests and the Node test client's redirect policy are independent.
export function offlineWorker(options,allowed=[]){
  let unexpected=0
  const mf=new Miniflare({...options,outboundService:async request=>{
    if(!allowed.includes(request.method+' '+request.url)||!options.outboundService){
      unexpected++
      return new Response(null,{status:502})
    }
    return options.outboundService(request)
  }})
  const dispatch=mf.dispatchFetch.bind(mf)
  mf.dispatchFetch=(url,init)=>dispatch(url,{...init,redirect:'manual'})
  test.after(()=>assert.equal(unexpected,0,'Unexpected outbound request blocked'))
  return mf
}
