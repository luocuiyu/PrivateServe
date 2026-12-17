import { createVault } from './vault.mjs'

import { createAccounts, sessionOf } from './accounts.mjs'
import { createRewards, today } from './rewards.mjs'

const modelsUrl = 'https://llm.quwork.cn/v1'
const ttl = 10 * 60 * 1000
const messages = {
  401: 'QuWork 凭据已失效，请重新登录或更换令牌。',
  402: 'QuWork 积分不足。',
  403: 'QuWork 拒绝访问，请检查账号和模型权限。',
  405: 'QuWork 拒绝了请求（HTTP 405）。请在 QuWork 官网核对服务状态，稍后重试。',
  429: 'QuWork 请求过于频繁，请稍后重试。'
}
function failure (status, message) {
  return Object.assign(new Error(message || messages[status] || 'QuWork 请求失败，HTTP ' + status), { status })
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
      reasoning: tags.some(tag => tag === 'reasoning' || tag === 'thinking') || null,
      images: tags.includes('vision') || null, tool_call: tags.includes('tools') || null
    })
  }
  return [...unique.values()]
}

export function createQuwork (dir, request = fetch, vault = createVault(dir)) {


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

  const store = createAccounts(vault)
  const rewards = createRewards(store, send)
  const cache = new Map()
  let cursor = 0, failovers = 0

  function runtime (account) {
    if (cache.get(account.id)?.key !== account.llmToken) cache.set(account.id, { key: account.llmToken })
    return cache.get(account.id)
  }

  async function discover (key) {
    const response = await send(modelsUrl + '/models', key)
    const models = normalizeModels((await response.json().catch(() => null))?.data)
    if (!models.length) throw failure(502, 'QuWork 未返回可用的对话模型。')
    return models
  }

  async function connect (input) {
    await store.ready
    const session = sessionOf(input)
    const models = await discover(session.llmToken)
    const id = await store.upsert(session, input.name)
    cache.set(id, { key: session.llmToken, models, at: Date.now() })
    rewards.forget(id)
    return id
  }

  async function remove (id) {
    await store.ready
    const target = id || store.state().accounts[0]?.id
    await store.remove(id)
    cache.delete(target)
    rewards.forget(target)
  }

  async function modelsFor (account, force = false) {
    const info = runtime(account)
    if (!info.pending && (force || !info.at || Date.now() - info.at >= ttl)) {
      info.pending = discover(account.llmToken).then(models => {
        Object.assign(info, { models, at: Date.now(), error: null })
      }).catch(error => {
        info.error = error.message
        if (!info.models) throw error
      }).finally(() => { info.pending = null })
    }
    await info.pending
    return info.models
  }

  async function catalog (force = false) {
    await store.ready
    const state = store.state()
    const enabled = state.accounts.filter(a => a.enabled)
    const lists = await Promise.all(enabled.map(a => modelsFor(a, force).catch(() => [])))
    const generic = new Map(), pinned = []
    enabled.forEach((account, i) => {
      if (!store.state().accounts.some(a => a.enabled && a.id === account.id && a.llmToken === account.llmToken)) return
      for (const model of lists[i]) {
        if (state.rotate || account.id === state.selectedId) generic.set(model.id, model)
        const id = 'quwork/' + account.id + '/' + model.raw_id
        if (state.accounts.length > 1 && id.length <= 150) {
          pinned.push({ ...model, id, display_name: '【' + account.name + '】' + model.display_name })
        }
      }
    })
    return [...generic.values(), ...pinned]
  }

  async function status () {
    await store.ready
    const state = store.state()
    const accounts = state.accounts.map(account => {
      const { id, name, enabled, reward } = account
      const info = runtime(account)
      return {
        id, name, enabled, creditsAvailable: Boolean(account.accessToken),
        models: info.models?.length || 0, message: info.error || rewards.problem(id) || null,
        lastStatus: info.lastStatus || null, lastUsedAt: info.lastUsedAt || null,
        coolingUntil: info.until > Date.now() ? info.until : null,
        reward: reward?.day === today() ? reward : null
      }
    })
    const selected = accounts.find(a => a.id === state.selectedId)
    return {
      accounts, selectedId: state.selectedId, strategy: state.strategy || 'round-robin', rotate: state.rotate, autoCheckin: state.autoCheckin, failovers,
      configured: accounts.length > 0, persistent: vault.persistent,
      creditsAvailable: Boolean(selected?.creditsAvailable), models: selected?.models || 0,
      message: store.error()
    }
  }

  async function forward (route, body, signal, version, onAccount) {
    if (!['/chat/completions', '/messages', '/responses'].includes(route)) throw failure(400, '不支持的协议。')
    await store.ready
    const { accounts, rotate, selectedId, strategy } = store.state()
    const pin = /^quwork\/(acc-(?:legacy|[a-f0-9]{12}))\/(.+)$/.exec(body.model)
    const modelId = pin ? 'quwork/' + pin[2] : body.model
    const candidates = accounts.filter(a => a.enabled && (pin ? pin[1] === a.id : rotate || a.id === selectedId))
    if (!candidates.length) throw failure(401, store.error() || '请先连接并启用对应的 QuWork 账号。')
    const rotating = !pin && rotate
    const start = rotating ? cursor++ % candidates.length : 0
    const ordered = [...candidates.slice(start), ...candidates.slice(0, start)]
    const targets = rotating ? await rewards.prioritize(ordered, strategy, signal) : ordered
    let lastError, cooling = false
    for (const account of targets) {
      signal?.throwIfAborted()
      const info = runtime(account)
      if (rotating && info.until > Date.now()) { cooling = true; continue }
      try {
        const selected = (await modelsFor(account)).find(model => model.id === modelId)
        if (!selected) continue
        signal?.throwIfAborted()
        if (!store.state().accounts.some(a => a.id === account.id && a.enabled && a.llmToken === account.llmToken)) continue
        const headers = { 'Content-Type': 'application/json', Accept: body.stream ? 'text/event-stream' : 'application/json' }
        if (route === '/messages') {
          headers['anthropic-version'] = version || '2023-06-01'
          headers['x-api-key'] = account.llmToken
        }
        if (lastError) failovers++
        onAccount?.(account.id)
        info.lastUsedAt = Date.now()
        const response = await send(modelsUrl + route, account.llmToken, {
          method: 'POST', headers, signal, body: JSON.stringify({ ...body, model: selected.raw_id })
        })
        info.lastStatus = response.status
        info.until = 0
        return response // Once headers arrive the stream belongs to this account.
      } catch (error) {
        signal?.throwIfAborted()
        info.lastStatus = error.status || 502
        if (!rotating || ![401, 402, 403, 429, 500, 502, 503, 504].includes(error.status)) throw error
        info.until = Date.now() + ([401, 402, 403].includes(error.status) ? 300000 : 60000)
        lastError = error
      }
    }
    if (lastError) throw lastError
    if (cooling) throw failure(429, '可用的 QuWork 账号正在冷却，请稍后重试。')
    throw failure(400, '该模型不在可用账号的目录中，请刷新目录。')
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

  return {
    status, catalog, forward, test, connect, remove, configure: store.configure,
    credits: rewards.credits, maintain: rewards.maintain,
    async checkin (id) {
      await store.ready
      return id === 'all' ? rewards.checkAll() : rewards.checkin(id)
    }
  }
}
