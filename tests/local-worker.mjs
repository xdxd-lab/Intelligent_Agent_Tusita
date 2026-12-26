import {existsSync} from 'node:fs'
import {spawn} from 'node:child_process'
import {mkdtemp, rm} from 'node:fs/promises'
import {createServer} from 'node:net'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const wrangler = join(root, 'node_modules/wrangler/bin/wrangler.js')

function portAvailable() {
  return new Promise((resolve, reject) => {
    const socket = createServer()
    socket.once('error', reject)
    socket.listen(0, '127.0.0.1', () => {
      const {port} = socket.address()
      socket.close(error => error ? reject(error) : resolve(port))
    })
  })
}

// Both smoke suites get a disposable D1 and an ephemeral loopback port.
// Never use the developer's persisted DB or require Cloudflare credentials.
export async function withLocalWorker({config, database, files, vars=[], ready}, check) {
  const temp = await mkdtemp(join(tmpdir(), 'tusita-smoke-'))
  const marker=join(temp,'network-policy')
  const common = ['--config', config, '--local', '--persist-to', join(temp,'state')]
  const env = {
    ...process.env, TUSITA_TEST_NETWORK:marker,
    NODE_OPTIONS:'--require="'+join(root,'tests/offline-wrangler.cjs')+'"', HOME:temp, XDG_CONFIG_HOME:join(temp,'config'), XDG_CACHE_HOME:join(temp,'cache'),
    CLOUDFLARE_TELEMETRY:'0', WRANGLER_SEND_METRICS:'false', WRANGLER_DISABLE_UPDATE_CHECK:'true',
    WRANGLER_HIDE_BANNER:'true', WRANGLER_WRITE_LOGS:'false', WRANGLER_LOG_PATH:join(temp,'logs'),
    WRANGLER_REGISTRY_PATH:join(temp,'registry'), MINIFLARE_REGISTRY_PATH:join(temp,'miniflare'),
    CLOUDFLARE_CF_FETCH_ENABLED:'false', NO_UPDATE_NOTIFIER:'1', CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV:'false'
  }
  delete env.CLOUDFLARE_API_TOKEN
  delete env.CLOUDFLARE_API_KEY

  let hung=false
  function run(args) {
    // d1 execute only applies SQL to the disposable database and loads no application code.
    const childEnv=args[0]==='dev'?env:{...env,NODE_OPTIONS:''}
    const proc = spawn(process.execPath, [wrangler, ...args], {cwd:root, env:childEnv, stdio:['ignore','pipe','pipe']})
    let output = ''
    const log = chunk => {
      const next=output+chunk.toString()
      if(next.includes("Worker's code had hung"))hung=true
      output=next.slice(-3000)
    }
    proc.stdout.on('data', log)
    proc.stderr.on('data', log)
    const done = new Promise(resolve => {
      proc.once('error', error => resolve({error}))
      proc.once('close', (code,signal) => resolve({code,signal}))
    })
    return {proc, done, output:()=>output}
  }

  let server
  try {
    for (const file of files) {
      const schema = run(['d1','execute',database,...common,'--file',file])
      const result = await schema.done
      if (result.code !== 0) throw result.error ?? Error('Local D1 schema failed ('+file+'): '+schema.output())
    }
    await rm(marker,{force:true})
    const port = await portAvailable()
    const base = 'http://127.0.0.1:'+port
    server = run(['dev',...common,'--ip','127.0.0.1','--port',String(port),'--inspector-port','0',
      ...vars.flatMap(value => ['--var',value])])
    const deadline = Date.now()+45000
    while (true) {
      if (!server.proc.pid || server.proc.exitCode !== null || server.proc.signalCode || Date.now() >= deadline) {
        throw Error('Local worker failed to start: '+server.output())
      }
      let started = false
      try { started = await ready(base) } catch { /* Port is not listening yet. */ }
      if (started) break
      await sleep(250)
    }
    if(!existsSync(marker))throw Error('Missing local Worker outbound policy')
    await check(base)
    if(hung)throw Error('workerd canceled a hung request')

  } finally {
    try {
      if (server) {
        server.proc.kill('SIGTERM')
        const timeout = setTimeout(() => server.proc.kill('SIGKILL'), 5000)
        const stopped = await server.done
        clearTimeout(timeout)
        if (stopped.error) throw stopped.error
        if (stopped.code !== 0 && stopped.signal !== 'SIGTERM') throw Error('Worker stopped unexpectedly: '+server.output())
      }
      if(existsSync(marker+'.blocked'))throw Error('Unexpected outbound request blocked')
    } finally {
      await rm(temp,{recursive:true,force:true,maxRetries:3})
    }
  }
}
