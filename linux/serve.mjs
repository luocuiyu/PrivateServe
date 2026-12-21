import http from 'node:http'
import { readFileSync } from 'node:fs'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { adminPassword, desktop, inContainer, secrets } from './storage.mjs'
import { once } from 'node:events'
import { checkRelease, version, preview } from './releases.mjs'

process.umask(0o077)
function origin (name, port) {
  const input = process.env[name] || 'http://127.0.0.1:' + port
  const url = new URL(input)
  if (url.origin !== input || !(url.protocol === 'https:' ||
      (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)))) {
    throw Error(name + ' must be a bare HTTPS origin or loopback HTTP origin')
  }
  return url
}
function port (name, fallback) {
  const n = Number(process.env[name] || fallback)
  if (!Number.isInteger(n) || n < 1024 || n > 65535) throw Error('Invalid ' + name)
  return n
}
const host = inContainer ? '0.0.0.0' : '127.0.0.1'
const adminPort = port('ADMIN_PORT', 8781)
const apiPort = port('API_PORT', 8780)
const admin = origin('ADMIN_ORIGIN', adminPort)
const api = origin('API_ORIGIN', apiPort)
if (apiPort === adminPort) throw Error('API_PORT and ADMIN_PORT must differ')
if (api.origin === admin.origin) throw Error('Use separate API and management origins')
const secure = admin.protocol === 'https:'
const cookie = desktop ? 'ps-desktop' : secure ? '__Host-ps-admin' : 'ps-admin'
const edition = desktop ? 'Desktop' : inContainer ? 'Docker' : 'Server'
const loginPage = readFileSync(new URL('./login.html', import.meta.url), 'utf8')
  .replace('/secrets/', secrets + '/').replace('容器内', inContainer ? '容器内' : '服务器上')
const sessions = new Map()
const lifetime = 8 * 60 * 60
let failures = 0
let resetAt = 0

// On a native host loopback is shared with other users. Authenticate internal hops.
process.env.PS_CALLBACK_PORT = String(admin.protocol === 'http:' && admin.port ? admin.port : adminPort)
const { internalKey, gatewayPort, freeLlmRequest } = await import('../server.mjs')

function reply (res, code, error) {
  res.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error }))
}
function login (res, message = '', code = 200) {
  res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8' })
  res.end(loginPage.replace('<!--error-->', message))
}
function redirect (res, location, token = '') {
  const age = token ? lifetime : 0
  res.writeHead(303, {
    Location: location,
    'Set-Cookie': cookie + '=' + token + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' + age + (secure ? '; Secure' : '')
  }).end()
}
async function signIn (req, res) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded') return reply(res, 415, '请使用登录表单')
  let body = ''
  for await (const chunk of req) {
    body += chunk
    if (body.length > 1024) return reply(res, 413, '登录数据过长')
  }
  const now = Date.now()
  if (now >= resetAt) { failures = 0; resetAt = now + 60000 }
  if (failures >= 10) return login(res, '尝试次数过多，请一分钟后重试。', 429)
  const input = Buffer.from(new URLSearchParams(body).get('password') || '')
  if (input.length !== adminPassword.length || !timingSafeEqual(input, Buffer.from(adminPassword))) {
    failures++
    return login(res, '管理密码不正确，请重试。', 401)
  }
  failures = 0
  for (const [key, expiry] of sessions) if (expiry <= now) sessions.delete(key)
  if (sessions.size >= 32) sessions.delete(sessions.keys().next().value)
  const token = randomBytes(32).toString('hex')
  sessions.set(token, now + lifetime * 1000)
  redirect(res, '/', token)
}

// Never forward cookies, client-supplied internal attempt IDs or proxy headers.
function forward (req, res, isAPI, health = false) {
  const headers = { 'x-privateserve-internal': internalKey }
  for (const name of ['content-type', 'content-length', 'accept', ...(isAPI
    ? ['authorization', 'x-api-key', 'anthropic-version', 'anthropic-beta'] : [])]) {
    if (req.headers[name] !== undefined) headers[name] = req.headers[name]
  }
  const upstream = http.request({
    hostname: '127.0.0.1', port: gatewayPort, method: req.method, path: req.url, headers
  }, response => {
    if (health) {
      response.resume()
      res.writeHead(response.statusCode, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: response.statusCode === 200 }))
      return
    }
    if (response.statusCode === 303 && response.headers.location === '/oauth/krowork/result') {
      response.resume()
      return res.writeHead(303, { Location: '/oauth/krowork/result' }).end()
    }
    for (const name of ['content-type', 'content-length', 'retry-after', 'www-authenticate',
      'x-local-model-gateway-upstream', 'x-privateserve-pool-attempts']) {
      if (response.headers[name] !== undefined) res.setHeader(name, response.headers[name])
    }
    res.writeHead(response.statusCode)
    res.flushHeaders()
    response.on('error', () => res.destroy())
    response.pipe(res)
  })
  upstream.on('error', () => {
    if (!res.headersSent && !res.destroyed) reply(res, 502, '网关暂不可用')
    else res.destroy()
  })
  res.on('close', () => { if (!res.writableEnded) upstream.destroy() })
  req.on('error', () => upstream.destroy())
  req.pipe(upstream)
}

function apiHandler (req, res) {
  const route = req.url.split('?')[0]
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Accel-Buffering', 'no')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  if (req.method === 'GET' && route === '/healthz') return forward(req, res, true, true)
  const get = /^\/v1\/(models|responses\/[a-zA-Z0-9_-]+)$/
  const post = /^\/v1\/(chat\/completions|messages(?:\/count_tokens)?|responses)$/
  if ((req.method === 'GET' && get.test(route)) || (req.method === 'POST' && post.test(route))) {
    return forward(req, res, true)
  }
  reply(res, 404, 'Unknown API endpoint')
}

// Only expose provider metadata and key management, never the router's admin token.
async function routerKeys (req, res) {
  const catalog = await freeLlmRequest('/admin/api/providers')
  if (!catalog.ok) throw Error()
  const { providers } = await catalog.json()
  const send = value => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value))
  if (req.method === 'GET') return send(providers.map(p => ({
    id: p.slug, name: p.name, host: p.sends_to, keys: p.keys.map(k => ({ id: k.id, masked: k.masked }))
  })))
  if (!['POST', 'DELETE'].includes(req.method)) return reply(res, 405, '无效操作')
  let raw = ''
  for await (const chunk of req) {
    raw += chunk
    if (raw.length > 16384) return reply(res, 413, '密钥过长')
  }
  const { provider, key, id } = JSON.parse(raw)
  const p = providers.find(item => item.slug === provider)
  const remove = req.method === 'DELETE'
  if (!p || (remove ? !p.keys.some(k => k.id === id && id) : typeof key !== 'string' || !key.trim())) {
    return reply(res, 400, '请检查供应商和密钥')
  }
  const result = await freeLlmRequest('/admin/api/keys', {
    method: req.method, headers: { 'content-type': 'application/json' },
    body: JSON.stringify(remove ? { provider, id } : { provider, key: key.trim() })
  })
  if (!result.ok) throw Error()
  const { test } = await result.json()
  send({ ok: true, verified: test?.ok ?? null })
}

function adminHandler (req, res) {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Referrer-Policy', 'same-origin')
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
  const route = req.url.split('?')[0]
  const get = req.method === 'GET'
  if (get && route === '/favicon.ico') return res.writeHead(204).end()
  // The provider redirects from another origin. The gateway verifies OAuth state and PKCE.
  if (get && req.headers.host === admin.host && /^\/oauth\/krowork\/(?:(cn|global)\/callback|result)$/.test(route)) {
    res.setHeader('Referrer-Policy', 'no-referrer')
    return forward(req, res, false)
  }
  if (req.headers.host !== admin.host || ((!get || req.headers.origin) && req.headers.origin !== admin.origin)) {
    return reply(res, 403, '管理地址不匹配，请核对 ADMIN_ORIGIN')
  }
  if (route === '/login') {
    if (get) return login(res)
    if (req.method === 'POST') return signIn(req, res).catch(() => reply(res, 400, '无效的登录请求'))
  }
  const token = req.headers.cookie?.split(/;\s*/).find(item => item.startsWith(cookie + '='))?.slice(cookie.length + 1)
  if (route === '/logout' && req.method === 'POST') {
    sessions.delete(token)
    return redirect(res, '/login')
  }
  if (!(sessions.get(token) > Date.now())) {
    if (get && route === '/') return redirect(res, '/login')
    res.setHeader('X-Session-Expired', '1')
    return reply(res, 401, '请先登录')
  }
  if (get && route === '/server-config.js') {
    res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' })
      .end('Object.assign(window,' + JSON.stringify({ serverAPI: api.origin, linuxEdition: edition, linuxVersion: 'v' + version + ' · 预览 ' + preview }) + ')')
    return
  }
  if (get && route === '/linux.js') {
    res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' }).end(readFileSync(new URL('./linux.js', import.meta.url)))
    return
  }
  if (route === '/admin/linux-router-keys') {
    return routerKeys(req, res).catch(() => reply(res, 502, '供应商操作未确认，请重新打开检查密钥列表。'))
  }
  if (get && route === '/admin/linux-release') {
    return checkRelease(edition).then(data => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(data)))
      .catch(() => reply(res, 502, '无法读取 GitHub 发行记录，请稍后重试或手动下载。'))
  }
  const asset = /^\/(?:healthz|[a-z-]+\.(?:js|css|png)|vendor-icons\/[a-z0-9-]+\.(?:svg|png))?$/
  if ((get && asset.test(route)) || (/^\/admin\/[a-zA-Z0-9/_-]+$/.test(route) && ['GET','POST','DELETE','PATCH'].includes(req.method))) {
    return forward(req, res, false)
  }
  reply(res, 404, 'Unknown console endpoint')
}

await once(http.createServer(apiHandler).listen(apiPort, host), 'listening')
await once(http.createServer(adminHandler).listen(adminPort, host), 'listening')
if (desktop) {
  const token = randomBytes(32).toString('hex')
  sessions.set(token, Infinity)
  process.send({ type: 'ready', origin: admin.origin, cookie, token })
  process.once('disconnect', () => process.exit())
}
console.log('PrivateServe Server • Console ' + admin.origin + ' • API ' + api.origin + '/v1')
