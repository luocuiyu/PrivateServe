import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { problem } from './adapters.mjs'
import { beginKroApp, beginKroBrowser, kroAppClient, validClient, verifyKroIdentity } from './krowork-login.mjs'
import { createKroPlugin } from './kro-plugin.mjs'

const bundledClients = createRequire(import.meta.url)('./krowork-clients.json')
const deviceGrant = 'urn:ietf:params:oauth:grant-type:device_code'
const portal = 'https://portal-identitycenter.myhuaweicloud.com/v1/'
const invalid = () => problem(502, '平台未返回完整的授权信息，请重新登录。')
const valid = value => typeof value === 'string' && /^[!-~]{1,16384}$/.test(value)
const expired = () => problem(410, '本次授权已结束，请重新登录。')

function loginUrl (value, domains) {
  const url = URL.parse(value)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port ||
    !domains.some(d => url.hostname === d || url.hostname.endsWith('.' + d))) throw invalid()
  return url.href
}

// Only the login page and the short confirmation code go to the UI.
// Keep the device grant, PKCE verifier and resulting credentials in the gateway.
export function deviceLogin (request = fetch, env = process.env, now = Date.now, clients = bundledClients) {
  function provider (id, region) {
    const global = region === 'global'
    if (id === 'minimax') {
      // Public MCode OAuth contract: MiniMax-AI/minimax-code, packages/oauth-core.
      const domain = global ? 'minimax.io' : 'minimax.cn'
      const base = 'https://account.' + domain + '/oauth2/'
      return { start: base + 'device/code', token: base + 'token', domains: [domain],
        client: 'mcode-public', scope: 'agent.default', audience: 'agent-backend' }
    }
    if (id === 'krowork' && (region === 'cn' || global)) {
      const domain = global ? 'kro.work' : 'krowork.com'
      const issuer = 'https://auth.' + domain + '/realms/krow'
      const base = issuer + '/protocol/openid-connect/'
      const prefix = global ? 'PRIVATESERVE_KROWORK_GLOBAL_' : 'PRIVATESERVE_KROWORK_CN_'
      const client = env[prefix + 'CLIENT_ID']
      return { base, issuer, browserClient: env[prefix + 'BROWSER_CLIENT_ID'] || clients[region],
        start: base + 'auth/device', token: base + 'token', profile: base + 'userinfo',
        client, scope: 'openid profile', domains: [domain] }
    }
    if (id === 'codearts' && !global) {
      const base = 'https://oidc.cn-north-4.myhuaweicloud.com/v1/'
      return { register: base + 'clients', start: base + 'device/authorize', token: base + 'tokens',
        domains: ['huaweicloud.com', 'myhuaweicloud.com'] }
    }
  }

  function availability (id, region, savedClient) {
    const p = provider(id, region)
    if (!p) return { reason: '暂未接入独立账号授权' }
    if (p.register) return { method: '华为云 IAM 身份中心', portal: true }
    if (id === 'krowork') {
      const device = valid(p.client)
      const browserReady = validClient(p.browserClient || savedClient)
      return { browser: true, browserReady, device, appLogin: true, method: '浏览器登录' }
    }
    return { method: '设备码登录' }
  }

  async function call (url, fields, json = false, headers = {}, polling = false) {
    let res, data
    try {
      res = await request(url, { method: fields ? 'POST' : 'GET', redirect: 'error',
        headers: json ? { 'Content-Type': 'application/json', ...headers } : headers,
        body: fields && (json ? JSON.stringify(fields) : new URLSearchParams(fields)),
        signal: AbortSignal.timeout(15000) })
      data = await res.json()
    } catch { throw problem(502, '无法连接授权服务，请检查网络并重试。') }
    if (!data || typeof data !== 'object') throw invalid()
    const code = data.error || data.status || data.error_code
    if (polling && ['authorization_pending', 'pending', 'slow_down'].includes(code)) return { pending: true, slow: code === 'slow_down' }
    if (['expired', 'expired_token'].includes(code)) throw expired()
    if (['invalid_client', 'unauthorized_client'].includes(code)) throw problem(403, '应用未获准使用当前登录方式，请检查应用 ID、地区及授权配置。')
    if (['denied', 'access_denied', 'invalid_grant'].includes(code)) throw problem(401, '授权被拒绝或已失效，请重新登录。')
    if (!res.ok || data.error || data.error_code) throw problem([401, 403].includes(res.status) ? res.status : 502,
      '平台未接受授权请求，请核对地区、授权方式和应用权限。')
    return data
  }

  async function begin (id, region, startUrl, browser) {
    const p = provider(id, region)
    if (!p) throw problem(400, '该地区暂不支持账号登录。')
    if (id === 'krowork' && browser) {
      if (browser.appLogin) return beginKroApp(p, region, now)
      const client = browser.client || p.browserClient || browser.savedClient ||
        await browser.register?.(p, region, browser.port)
      return beginKroBrowser(p, region, client, browser.port, now)
    }
    if (id === 'krowork' && !valid(p.client)) throw problem(400, '需配置支持设备授权的 KroWork 应用 ID。')
    const { reason } = availability(id, region)
    if (reason) throw problem(400, reason)
    const client = { client_id: p.client }
    const options = {}
    let verifier
    if (p.register) {
      try { options.start_url = loginUrl(startUrl, p.domains) } catch { throw problem(400, '请输入华为云 IAM 身份中心的 HTTPS 用户门户地址。') }
      const registration = await call(p.register, { client_name: 'PrivateServe', client_type: 'public',
        token_endpoint_auth_method: 'client_secret_post', scopes: ['openid'],
        grant_types: [deviceGrant], response_types: ['code'] }, true)
      if (!valid(registration.client_id) || !valid(registration.client_secret)) throw invalid()
      Object.assign(client, { client_id: registration.client_id, client_secret: registration.client_secret })
    } else {
      options.scope = p.scope
      if (p.audience) {
        verifier = randomBytes(32).toString('base64url')
        options.audience = p.audience
        options.code_challenge_method = 'S256'
        options.code_challenge = createHash('sha256').update(verifier).digest('base64url')
      }
    }
    const data = await call(p.start, { ...client, ...options }, !!p.register)
    const legacy = id === 'minimax' && !data.device_code && !!data.expired_in
    const code = data.user_code
    if (!valid(code) || code.length > 64 || (!legacy && !valid(data.device_code))) throw invalid()
    const url = loginUrl(data.verification_uri_complete || data.verification_uri || data.verification_url, p.domains)
    const seconds = Number(data.expires_in ?? data.expired_in)
    const ttl = seconds > 1e12 ? seconds - now() : seconds * 1000
    if (!(ttl > 0)) throw invalid()
    const expires = now() + Math.min(ttl, 900000)
    const interval = Math.max(1500, Number(data.interval) * (legacy ? 1 : 1000) || 5000)
    const fields = { ...client, grant_type: deviceGrant, ...(legacy ? { user_code: code } : { device_code: data.device_code }) }
    if (verifier) fields.code_verifier = verifier
    return { id, region, fields, interval, expires, next: now() + interval, prompt: { url, code, expires, interval } }
  }

  // IAM authorization is short lived. Only retain the explicitly chosen temporary role.
  async function roles (access) {
    async function list (path, key) {
      const rows = []
      let marker
      do {
        const url = new URL(portal + path)
        if (marker) url.searchParams.set('marker', marker)
        const page = await call(url.href, null, false, { 'access-token': access })
        rows.push(...(page[key] || []))
        marker = page.page_info?.next_marker
        if (marker && (!page[key]?.length || rows.length >= 2000)) throw invalid()
      } while (marker)
      return rows
    }
    const choices = []
    for (const account of await list('assigned-accounts', 'account_list')) {
      const target = account.account_id
      if (!valid(target)) continue
      for (const role of await list('assigned-agencies?account_id=' + encodeURIComponent(target), 'agency_list')) {
        if (role.account_id !== target || !valid(role.agency_urn)) continue
        choices.push({ target, urn: role.agency_urn, name: (account.account_name || target) + ' · ' + (role.permission_set_name || role.agency_name) })
      }
    }
    if (!choices.length) throw problem(403, '此身份没有分配可用的华为云账号和委托。')
    return choices
  }

  const kroPlugin = createKroPlugin(provider('krowork', 'cn'), call, now)

  async function exchange (id, region, data, old, browserClient = old?.browserClient, nonce) {
    if (!valid(data.access_token) || String(data.token_type).toLowerCase() !== 'bearer' ||
      !(data.expires_in > 0 && data.expires_in < 31536000)) throw invalid()
    const refresh = data.refresh_token || old?.refresh
    if (refresh && !valid(refresh)) throw invalid()
    let expires = now() + Number(data.expires_in) * 1000
    const config = { id, region, mode: 'direct', key: data.access_token }
    let info, subject
    if (id === 'minimax') {
      const host = region === 'global' ? 'agent.minimax.io' : 'agent.minimax.cn'
      const result = await call('https://' + host + '/matrix/api/v1/user/profile', null, false, { Authorization: 'Bearer ' + config.key })
      info = result.data || result
      subject = info.user_id ?? info.userId ?? info.id
    } else {
      const p = provider(id, region)
      if (!valid(data.id_token)) throw invalid()
      const claims = browserClient && await verifyKroIdentity(call, p, data.id_token, browserClient, nonce, now)
      // The native login requests only openid. Use the verified ID token,
      // without assuming the account granted profile or userinfo access.
      info = browserClient === kroAppClient ? claims :
        await call(p.profile, null, false, { Authorization: 'Bearer ' + config.key })
      subject = info.sub
      if (claims) {
        if (claims.sub !== subject) throw invalid()
        expires = Math.min(expires, claims.exp * 1000)
      }
      Object.assign(config, { key: data.id_token, userId: subject, deviceId: old?.config.deviceId || randomUUID() })
    }
    if (!valid(String(subject ?? '')) || (old && old.subject !== String(subject))) throw invalid()
    return { config, subject: String(subject), name: String(info.user_name || info.name || info.preferred_username || subject).slice(0, 50),
      refresh, expires, browserClient, plugin: false }
  }

  async function poll (flow, choice) {
    if (now() >= flow.expires) throw expired()
    const { id, region } = flow
    if (flow.prompt.browser) {
      if (flow.denied) throw problem(401, 'KroWork 授权未完成，请检查应用权限或重新登录。')
      if (!flow.fields) return { pending: true, interval: flow.prompt.interval }
      const data = await call(provider(id, region).token, flow.fields)
      return { grant: await exchange(id, region, data, null, flow.client, flow.nonce) }
    }
    if (!flow.choices) {
      if (now() < flow.next) return { pending: true, interval: flow.next - now() }
      const p = provider(id, region)
      const data = await call(p.token, flow.fields, !!p.register, {}, true)
      if (data.pending) {
        if (data.slow) flow.interval += 5000
        flow.next = now() + flow.interval
        return { pending: true, interval: flow.interval }
      }
      if (!p.register) return { grant: await exchange(id, region, data) }
      if (!valid(data.access_token)) throw invalid()
      flow.choices = await roles(data.access_token)
      flow.access = data.access_token
    }
    if (choice == null) return { choices: flow.choices.map(item => item.name) }
    const role = Number.isInteger(choice) && flow.choices[choice]
    if (!role) throw problem(400, '请先选择授权委托。')
    const query = new URLSearchParams({ target_account_id: role.target, agency_urn: role.urn })
    const data = await call(portal + 'credentials?' + query, null, false, { 'access-token': flow.access })
    const { access_key_id: key, secret_access_key: secret, session_token: securityToken, expiration } = data.agency_credentials || {}
    const expires = expiration > 1e12 ? Number(expiration) : expiration * 1000
    if (![key, secret, securityToken].every(valid) || !(expires > now())) throw invalid()
    return { grant: { config: { id, region, mode: 'direct', key, secret, securityToken },
      subject: role.target + '/' + role.urn, name: role.name.slice(0, 50), expires } }
  }

  async function renew (account) {
    const { id, region } = account.config
    if (id === 'krowork' && region === 'cn' && account.plugin) return kroPlugin.renew(account)
    const p = provider(id, region)
    if (!p) throw problem(400, '该地区暂不支持续期。')
    const client = account.browserClient || p?.client
    if (!account.refresh || !client) throw problem(401, '此账号需要重新登录。')
    const fields = { grant_type: 'refresh_token', client_id: client, refresh_token: account.refresh,
      scope: id === 'krowork' && client === kroAppClient ? 'openid' : p.scope }
    if (p.audience) fields.audience = p.audience
    return exchange(id, region, await call(p.token, fields), account)
  }
  return { availability, begin, poll, renew, beginDesktop: kroPlugin.begin }
}
