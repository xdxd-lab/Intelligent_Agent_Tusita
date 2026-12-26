// Only these errors are safe to expose to callers. Never echo a database error or a request body.
export class InputError extends Error {
  readonly status: number

  constructor(message: string, status = 400) {
    super(message)
    this.status = status
  }
}

export function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function clean(value: unknown, max = 2000) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || value.includes('\0')) {
    throw new InputError('請檢查內容與長度')
  }
  return value.trim()
}

export function roomId(value: unknown) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(value)) {
    throw new InputError('房間編號格式錯誤')
  }
  return value
}

export function cursor(value: unknown, minimum = 0) {
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < minimum) {
    throw new InputError('訊息編號格式錯誤')
  }
  return n
}

// Count actual bytes even for chunked uploads. Never buffer the whole request before enforcing the limit.
export async function readObject(request: Request, maxBytes = 24_000) {
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new InputError('需要 application/json', 415)
  }
  try {
    const parsed:unknown=JSON.parse(await readBody(request,maxBytes))
    if (record(parsed)) return parsed
  } catch (error) {
    if (error instanceof InputError) throw error
  }
  throw new InputError('請提供有效的 JSON 物件')
}

export async function readBody(request:Request,maxBytes=16_384){
  const bytes=await readBytes(request,maxBytes)
  try{return new TextDecoder('utf-8',{fatal:true}).decode(bytes)}
  catch{throw new InputError('請提供有效的 JSON 物件')}
}

export async function readBytes(request:Request,maxBytes:number){
  const tooLarge = new InputError('請求超過大小上限', 413)
  if (Number(request.headers.get('content-length')) > maxBytes) throw tooLarge
  const reader = request.body?.getReader()
  const invalid = new InputError('請提供有效的 JSON 物件')
  if (!reader) throw invalid
  try {
    const bytes = new Uint8Array(maxBytes)
    let size = 0
    while (true) {
      const {done, value} = await reader.read()
      if (done) break
      if (size + value.byteLength > maxBytes) {
        void reader.cancel().catch(() => {})
        throw tooLarge
      }
      bytes.set(value, size)
      size += value.byteLength
    }
    return bytes.subarray(0,size)
  } catch (error) {
    throw error instanceof InputError ? error : invalid
  } finally {
    reader.releaseLock()
  }
}
