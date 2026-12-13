// Local resource-server boundary. No issuer discovery or network key lookup.
export type IdentityConfig = {
  ISSUER: string
  AUDIENCE: string
  SUBJECT_A: string
  SUBJECT_B: string
  PUBLIC_JWK: string
}

export type Principal = { actor: 'A' | 'B'; scopes: Set<string> }

function decode(segment: string) {
  if (!/^[A-Za-z0-9_-]+$/.test(segment)) throw Error('Invalid JWT segment')
  return Uint8Array.from(atob(segment.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0))
}

function parse(segment: string) {
  const item = JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(decode(segment)))
  if (!item || typeof item !== 'object' || Array.isArray(item)) throw Error('Invalid JWT object')
  return item as Record<string, unknown>
}

export function createAuthenticator(config: IdentityConfig) {
  const {ISSUER, AUDIENCE, SUBJECT_A, SUBJECT_B, PUBLIC_JWK} = config
  if (![ISSUER, AUDIENCE, SUBJECT_A, SUBJECT_B].every(v => typeof v === 'string' && v && v === v.trim())
      || SUBJECT_A === SUBJECT_B) throw Error('Invalid probe identity mapping')

  const jwk = JSON.parse(PUBLIC_JWK)
  if (jwk.kty !== 'RSA' || jwk.d || (jwk.alg && jwk.alg !== 'RS256')) throw Error('Expected RSA public key')
  const algorithm = 'RSASSA-PKCS1-v1_5'
  return async (request: Request): Promise<Principal | 401 | 403> => {
    const token = /^Bearer ([^\s]+)$/i.exec(request.headers.get('Authorization') ?? '')?.[1]
    if (!token || token.length > 8192) return 401
    const parts = token.split('.')
    if (parts.length !== 3) return 401
    const [header, payload, signature] = parts
    const key = await crypto.subtle.importKey('jwk', jwk, {name:algorithm, hash:'SHA-256'}, false, ['verify'])
    try {
      const meta = parse(header)
      if (meta.alg !== 'RS256' || meta.crit !== undefined || meta.b64 !== undefined) return 401
      // Verify the original encoded segments. Re-serializing JSON can change the signed bytes.
      const input = new TextEncoder().encode(header + '.' + payload)
      if (!await crypto.subtle.verify(algorithm, key, decode(signature), input)) return 401

      const {iss, aud, sub, exp, nbf, scope} = parse(payload)
      const now = Date.now() / 1000
      const audiences = Array.isArray(aud) ? aud : [aud]
      if (iss !== ISSUER || !audiences.every(v => typeof v === 'string') || !audiences.includes(AUDIENCE)
          || typeof sub !== 'string' || !sub || typeof exp !== 'number' || !Number.isFinite(exp) || exp <= now
          || (nbf !== undefined && (typeof nbf !== 'number' || !Number.isFinite(nbf) || nbf > now))) return 401
      const actor = sub === SUBJECT_A ? 'A' : sub === SUBJECT_B ? 'B' : null
      if (!actor) return 403
      return {actor, scopes:new Set(typeof scope === 'string' ? scope.split(' ') : [])}
    } catch {
      return 401
    }
  }
}
