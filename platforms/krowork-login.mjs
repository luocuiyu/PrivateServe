import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto'
import { problem } from './adapters.mjs'

const random = () => randomBytes(32).toString('base64url')
const invalid = () => problem(401, 'KroWork 登录身份校验失败，请核对地区与应用 ID 后重新登录。')
export const validClient = value => typeof value === 'string' && /^[a-zA-Z0-9._~-]{1,255}$/.test(value)

// The port belongs to our listening server. Never use a redirect supplied by the UI.
export function beginKroBrowser (provider, region, client, port, now) {
  if (!validClient(client)) throw problem(400, '请输入该地区获准使用浏览器授权的 KroWork 应用 ID。')
  const redirect = 'http://127.0.0.1:' + port + '/oauth/krowork/' + region + '/callback'
  const state = random(), nonce = random(), verifier = random()
  const expires = now() + 300000
  const params = new URLSearchParams({
    client_id: client, redirect_uri: redirect, response_type: 'code', scope: provider.scope,
    state, nonce, code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url')
  })
  const flow = {
    id: 'krowork', region, expires, nonce, client,
    prompt: { browser: true, url: provider.base + 'auth?' + params, expires, interval: 1200 },
    accept (query) {
      if (flow.fields || flow.denied || now() >= expires ||
          query.getAll('state').length !== 1 || query.get('state') !== state ||
          (query.has('iss') && (query.getAll('iss').length !== 1 || query.get('iss') !== provider.issuer))) return false
      if (query.has('error')) {
        if (query.has('code')) return false
        flow.denied = true
        return true
      }
      const code = query.get('code')
      if (query.getAll('code').length !== 1 || !/^[!-~]{1,4096}$/.test(code)) return false
      flow.fields = { grant_type: 'authorization_code', client_id: client, redirect_uri: redirect, code, code_verifier: verifier }
      return true
    }
  }
  return flow
}

// Only use keys published by the configured regional issuer, including on renewal.
export async function verifyKroIdentity (call, provider, token, client, nonce, now) {
  const parts = token.split('.')
  if (parts.length !== 3 || parts.some(part => !/^[\w-]+$/.test(part))) throw invalid()
  try {
    const decode = part => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'))
    const header = decode(parts[0])
    if (header.alg !== 'RS256' || !header.kid || header.crit) throw invalid()
    const { keys } = await call(provider.base + 'certs')
    const key = keys.find(k => k.kid === header.kid && k.kty === 'RSA' &&
      (!k.use || k.use === 'sig') && (!k.alg || k.alg === header.alg))
    if (!key || !verify('RSA-SHA256', Buffer.from(parts[0] + '.' + parts[1]),
      createPublicKey({ key, format: 'jwk' }), Buffer.from(parts[2], 'base64url'))) throw invalid()
    const claims = decode(parts[1])
    const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
    const time = now() / 1000
    if (claims.iss !== provider.issuer || !audience.includes(client) ||
        ((audience.length > 1 || claims.azp != null) && claims.azp !== client) ||
        typeof claims.sub !== 'string' || !claims.sub ||
        !Number.isFinite(claims.exp) || claims.exp <= time ||
        !Number.isFinite(claims.iat) || claims.iat > time + 60 ||
        (claims.nbf != null && !(claims.nbf <= time + 60)) ||
        (nonce && claims.nonce !== nonce)) throw invalid()
    return claims
  } catch (error) {
    if (error.status === 502) throw error
    throw invalid()
  }
}
