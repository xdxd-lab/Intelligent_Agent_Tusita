import next from 'vinext/server/fetch-handler'
import {handleApi} from './api.ts'

export default {
  fetch(request: Request, env: Cloudflare.Env, ctx: ExecutionContext) {
    const path = new URL(request.url).pathname
    if (path.startsWith('/api/') || path === '/mcp' || env.TUSITA_ADMIN_LOGIN==='1' &&
      (path==='/admin'||path.startsWith('/oauth/')||path.startsWith('/.well-known/oauth-'))) {
      return handleApi(request, env, ctx)
    }
    return next.fetch(request, env, ctx)
  }
}
