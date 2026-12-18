import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto'
import { createServer } from 'node:http'
import { problem } from './adapters.mjs'

const random = () => randomBytes(32).toString('base64url')
const invalid = () => problem(401, 'KroWork 登录身份校验失败，请核对地区与应用 ID 后重新登录。')
export const validClient = value => typeof value === 'string' && /^[a-zA-Z0-9._~-]{1,255}$/.test(value)

function callbackUrl (port, region) {
  return 'http://127.0.0.1:' + port + '/oauth/krowork/' + region + '/callback'
}

// Dynamic registration is only attempted on an explicit login, never during discovery of accounts.
export function kroRegistration (request, getVault) {
  const pending = new Map()
  const cached = new Map()
  const unavailable = () => problem(403, 'KroWork 未允许本机自动注册。请联系 PrivateServe 发布者配置此地区的登录授权。')
  const unsaved = new Set()

  async function persist (region, vault, entry) {
    try {
      await vault.save(entry)
      unsaved.delete(region)
    } catch {
      unsaved.add(region)
      throw problem(500, 'KroWork 登录配置未能保存，请检查当前用户权限。')
    }
  }

  async function loadOrRegister (provider, region, redirect) {
    const vault = getVault(region)
    let saved = cached.get(region)
    if (!saved) {
      try { saved = await vault.load() } catch { throw problem(500, '无法读取本机 KroWork 登录配置，请检查当前用户权限。') }
    }
    if (saved) {
      if (saved.redirect !== redirect || saved.issuer !== provider.issuer || !validClient(saved.client)) {
        throw problem(409, '本机 KroWork 注册信息与当前回调地址不匹配，请检查网关端口。')
      }
      cached.set(region, saved)
      if (unsaved.has(region)) await persist(region, vault, saved)
      return saved.client
    }
    const endpoint = provider.issuer + '/clients-registrations/openid-connect'
    const options = () => ({ redirect: 'error', signal: AbortSignal.timeout(15000) })
    let data
    try {
      const discovery = await request(provider.issuer + '/.well-known/openid-configuration', options())
      if (!discovery.ok) throw Error()
      const metadata = await discovery.json()
      if (metadata.issuer !== provider.issuer || metadata.registration_endpoint !== endpoint) throw unavailable()
      const response = await request(endpoint, {
        ...options(), method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_name: 'PrivateServe', application_type: 'native', redirect_uris: [redirect],
          token_endpoint_auth_method: 'none', response_types: ['code'],
          grant_types: ['authorization_code', 'refresh_token'], scope: provider.scope
        })
      })
      if (response.status === 429) throw problem(429, 'KroWork 注册请求过于频繁，请稍后再试。')
      if (response.status === 400) throw problem(400, 'KroWork 未接受注册参数，请向 PrivateServe 发布者反馈地区和回调地址。')
      if ([401, 403, 404, 405].includes(response.status)) throw unavailable()
      if (!response.ok) throw Error()
      data = await response.json()
    } catch (error) {
      if (error.status) throw error
      throw problem(502, '未能确认 KroWork 注册结果，请检查网络与授权服务。')
    }
    if (!validClient(data?.client_id) || data.client_secret || data.token_endpoint_auth_method !== 'none' ||
        !Array.isArray(data.redirect_uris) || !data.redirect_uris.includes(redirect)) throw unavailable()
    // No registration credentials or response body are forwarded to the UI.
    const entry = { client: data.client_id, issuer: provider.issuer, redirect }
    cached.set(region, entry)
    await persist(region, vault, entry)
    return entry.client
  }

  return (provider, region, port) => {
    const redirect = callbackUrl(port, region)
    if (!pending.has(redirect)) {
      pending.set(redirect, loadOrRegister(provider, region, redirect).finally(() => pending.delete(redirect)))
    }
    return pending.get(redirect)
  }
}

export const kroAppClient = 'krow-app'
const appHost = '127.0.0.1:17321'

// The public native client has a fixed loopback redirect. Listen only during a
// login started here. Never reuse an authorization URL from another process.
export async function beginKroApp (provider, region, now) {
  const flow = browserFlow({ ...provider, scope: 'openid' }, region, kroAppClient, 'http://' + appHost + '/callback', now)
  flow.loopback = true
  const server = createServer({ headersTimeout: 5000, requestTimeout: 10000 }, (req, res) => {
    const headers = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', Connection: 'close',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'", 'Content-Type': 'text/plain; charset=utf-8' }
    if (req.method !== 'GET' || req.socket.remoteAddress !== '127.0.0.1' ||
        req.headers.host !== appHost || !req.url.startsWith('/callback?')) {
      res.writeHead(403, headers).end('仅限本机登录回调。')
      return
    }
    if (!flow.accept(new URLSearchParams(req.url.slice('/callback?'.length)))) {
      res.writeHead(400, headers).end('与本次 PrivateServe 登录不匹配，请返回原应用重试。')
      return
    }
    const nonce = random()
    headers['Content-Type'] = 'text/html; charset=utf-8'
    headers['Content-Security-Policy'] += "; script-src 'nonce-" + nonce + "'"
    const message = flow.denied ? '授权未完成，请返回 PrivateServe 重试。' : '已收到授权，请返回 PrivateServe 查看登录结果。可以关闭此页。'
    res.writeHead(200, headers).end('<!doctype html><meta charset="utf-8"><title>PrivateServe · KroWork</title>' +
      '<script nonce="' + nonce + '">history.replaceState(null,"","/")</script><p>' + message + '</p>')
    server.close()
  })
  server.unref()
  await new Promise((resolve, reject) => {
    server.once('error', err => reject(err.code === 'EADDRINUSE'
      ? problem(409, '登录端口 17321 正在使用。请先完成或取消其他 KroWork 登录，然后重试。')
      : problem(502, '无法打开本机登录端口 17321，请检查本机网络设置。')))
    server.listen({ host: '127.0.0.1', port: 17321, exclusive: true }, resolve)
  })
  flow.cancel = async () => {
    flow.denied = true
    server.close()
    server.closeAllConnections()
  }
  return flow
}

// The port belongs to our listening server. Never use a redirect supplied by the UI.
export function beginKroBrowser (provider, region, client, port, now) {
  if (!validClient(client)) throw problem(400, '请输入该地区获准使用浏览器授权的 KroWork 应用 ID。')
  if (client === kroAppClient) throw problem(400, '请直接点击「浏览器登录」，无需填写桌面客户端 ID。')
  return browserFlow(provider, region, client, callbackUrl(port, region), now)
}

function browserFlow (provider, region, client, redirect, now) {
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
