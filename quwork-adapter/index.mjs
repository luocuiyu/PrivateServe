import { createVault } from './vault.mjs'

const modelsUrl = 'https://llm.quwork.cn/v1'
const accountUrl = 'https://llm.rrzu.com/api/user/self'
const ttl = 10 * 60 * 1000
const messages = {
  401: 'QuWork 凭据已失效，请重新登录或更换令牌。',
  402: 'QuWork 积分不足。',
  403: 'QuWork 拒绝访问，请检查账号和模型权限。',
  405: 'QuWork 拒绝了当前网络的请求。',
  429: 'QuWork 请求过于频繁，请稍后重试。'
}
function failure (status, message) {
  return Object.assign(new Error(message || messages[status] || 'QuWork 请求失败，HTTP ' + status), { status })
}
function token (value) {
  if (typeof value !== 'string' || !/^[!-~]{1,8192}$/.test(value.trim())) {
    throw failure(400, '请提供有效的 QuWork 令牌。')
  }
  return value.trim()
}
function number (value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null
  return Number.isFinite(Number(value)) ? Number(value) : null
}

export function normalizeModels (data) {
  if (!Array.isArray(data)) throw failure(502, 'QuWork 模型目录格式异常。')
  const unique = new Map()
  for (const item of data) {
    const id = item?.id
    if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9._:+/-]{0,141}$/i.test(id)) continue
    const tags = Array.isArray(item.ability_tags) ? item.ability_tags : []
    if (tags.some(tag => /^(image|video|audio|embedding|tts|rerank)$/i.test(tag)) ||
        /(^|[-_/])(embedding|rerank|tts|whisper|text-to-image|text-to-video)([-_/]|$)/i.test(id)) continue
    unique.set(id, {
      id: 'quwork/' + id, raw_id: id, region: 'quwork',
      vendor: typeof item.owned_by === 'string' ? item.owned_by : '',
      display_name: typeof item.display_name === 'string' ? item.display_name : id,
      created_at: new Date(0).toISOString(),
      max_input: number(item.context_length) || 0, max_output: number(item.max_tokens) || 0,
      credit_multiplier: number(item.credit_multiplier),
      images: tags.includes('vision') || null, tool_call: tags.includes('tools') || null
    })
  }
  return [...unique.values()]
}

export function createQuwork (dir, request = fetch, vault = createVault(dir)) {
  let current, loadError, saving = false
  const ready = vault.load().then(saved => {
    if (saved) current = { llmToken: token(saved.llmToken), accessToken: saved.accessToken && token(saved.accessToken) }
  }).catch(() => { loadError = '无法读取 QuWork 凭据，请重新登录或移除账号。' })

  async function send (url, key, options = {}) {
    const headers = { Authorization: 'Bearer ' + key, ...options.headers }
    let result
    try {
      result = await request(url, { signal: AbortSignal.timeout(15000), ...options, headers, redirect: 'error' })
    } catch (error) {
      if (error.name === 'TimeoutError') throw failure(504, 'QuWork 请求超时。')
      throw failure(502, 'QuWork 连接失败，请检查网络。')
    }
    if (!result.ok) {
      await result.body?.cancel().catch(() => {})
      throw failure(result.status)
    }
    return result
  }

  async function refresh (account) {
    if (!account.pending) {
      account.pending = (async () => {
        const response = await send(modelsUrl + '/models', account.llmToken)
        const models = normalizeModels((await response.json().catch(() => null))?.data)
        if (!models.length) throw failure(502, 'QuWork 未返回可用的对话模型。')
        account.models = models
        account.at = Date.now()
        account.error = null
      })().catch(error => {
        account.error = error.message
        throw error
      }).finally(() => { account.pending = null })
    }
    await account.pending
  }

  async function catalog (force = false) {
    await ready
    const account = current
    if (!account) return []
    if (force || !account.at || Date.now() - account.at >= ttl) {
      await refresh(account).catch(() => {}) // Keep the last working catalog on a temporary outage.
    }
    return current?.models || []
  }

  async function change (input) {
    await ready
    if (saving) throw failure(409, 'QuWork 账号正在更新，请稍后再试。')
    saving = true
    try {
      if (input === null) {
        await vault.clear()
        current = null
      } else {
        const session = { llmToken: token(input?.llmToken) }
        if (input.accessToken) session.accessToken = token(input.accessToken)
        const next = { ...session }
        await refresh(next)
        await vault.save(session)
        current = next
      }
      loadError = null
    } finally { saving = false }
  }

  async function status () {
    await ready
    return {
      configured: Boolean(current), persistent: vault.persistent,
      creditsAvailable: Boolean(current?.accessToken), models: current?.models?.length || 0,
      message: loadError || current?.error || null
    }
  }

  async function credits () {
    await ready
    const account = current
    if (!account?.accessToken) throw failure(400, '查询积分需要网页登录，单独的模型令牌仅用于调用模型。')
    const response = await send(accountUrl, account.accessToken)
    const payload = await response.json().catch(() => null)
    const points = payload?.data?.points_entitlement
    if (current !== account || !points || payload.success === false) throw failure(502, '积分暂不可用，请刷新或重新登录。')
    return {
      total: number(points.total_points), permanent: number(points.permanent_points),
      limited: number(points.limited_points), subscription: number(points.active_subscription?.remaining_points)
    }
  }

  async function forward (route, body, signal, version) {
    if (!['/chat/completions', '/messages', '/responses'].includes(route)) throw failure(400, '不支持的协议。')
    await ready
    const account = current
    if (!account) throw failure(401, loadError || '请先在来源与账号中连接 QuWork。')
    const selected = (await catalog()).find(item => item.id === body.model)
    if (account !== current) throw failure(409, 'QuWork 账号已更换，请重试。')
    if (!selected) throw failure(400, account.error || '请刷新目录并选择有效的 QuWork 对话模型。')
    const headers = { 'Content-Type': 'application/json', Accept: body.stream ? 'text/event-stream' : 'application/json' }
    if (route === '/messages') {
      headers['anthropic-version'] = version || '2023-06-01'
      headers['x-api-key'] = account.llmToken
    }
    return send(modelsUrl + route, account.llmToken, {
      method: 'POST', headers, signal, body: JSON.stringify({ ...body, model: selected.raw_id })
    })
  }

  async function test (model) {
    const start = Date.now()
    const response = await forward('/chat/completions', {
      model, messages: [{ role: 'user', content: '只回复 OK' }], max_tokens: 128, stream: false
    }, AbortSignal.timeout(45000))
    const reply = (await response.json().catch(() => null))?.choices?.[0]?.message?.content
    if (typeof reply !== 'string' || !reply.trim()) throw failure(502, 'QuWork 未返回有效文本。')
    return { ok: true, model, region: 'quwork', latencyMs: Date.now() - start, reply: reply.slice(0, 80), checkedAt: new Date().toISOString() }
  }

  return { status, catalog, credits, forward, test, connect: input => change(input || {}), remove: () => change(null) }
}
