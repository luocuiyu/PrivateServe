import path from 'node:path'
import { createAccountPools, isAccountModel } from './account-pool.mjs'
import { createVault } from '../quwork-adapter/vault.mjs'
import { adapter, hasQuota, platforms, problem, validateConfig } from './adapters.mjs'

const methods = ['chat', 'messages', 'responses']
const idOf = model => String(model).split('/')[0]
// Legacy platform keys have no regional prefix. Keep old international keys dormant.
const legacyGlobalKro = record => record?.id === 'krowork' && record.region === 'global'
export const isPlatform = model => isAccountModel(model) || (typeof model === 'string' && model.includes('/') &&
  Object.hasOwn(platforms, idOf(model)))

export function createPlatforms (dir, request = fetch, vault = createVault(path.join(dir, 'platforms')), accounts = createAccountPools(dir, request)) {
  const entries = new Map()
  const paused = []
  const pending = new Set()
  let locked = false
  const ready = vault.load().then(saved => {
    for (const record of saved || []) {
      if (legacyGlobalKro(record)) {
        paused.push(record)
        continue
      }
      const config = validateConfig(record)
      entries.set(config.id, { config, enabled: record.enabled !== false, rows: [] })
    }
  }).catch(() => { locked = true; entries.clear() })

  // Serialize encrypted writes across platforms, while unrelated discoveries can run in parallel.
  let tail = ready
  function commit (id, entry) {
    const task = tail.then(async () => {
      const next = new Map(entries)
      if (entry) next.set(id, entry)
      else next.delete(id)
      const records = paused.concat([...next.values()].map(item => ({ ...item.config, enabled: item.enabled })))
      if (records.length) await vault.save(records)
      else await vault.clear()
      if (entry) entries.set(id, entry)
      else entries.delete(id)
    })
    tail = task.catch(() => {})
    return task
  }

  async function discover (entry, force = false) {
    if (entry.pending) {
      await entry.pending
      if (force && entry.error) throw problem(502, entry.error)
      return
    }
    if (!force && Date.now() - entry.checked < (entry.error ? 60000 : 600000)) return
    entry.pending = adapter(entry.config, request).discover().then(rows => {
      Object.assign(entry, { rows, error: null, updated: Date.now() })
    }).catch(error => {
      entry.error = error.status ? error.message : '上游模型目录格式异常。'
      if (force) throw problem(error.status || 502, entry.error)
    }).finally(() => { entry.checked = Date.now(); entry.pending = null })
    return entry.pending
  }

  async function status () {
    await ready
    return {
      persistent: vault.persistent, locked,
      platforms: Object.entries(platforms).map(([id, { name, auth, fields, protocols, international }]) => {
        const item = entries.get(id)
        return { id, name, auth, fields, protocols, international: id !== 'krowork' && international, configured: !!item, enabled: !!item?.enabled,
          region: item?.config.region, mode: item?.config.mode, count: item?.rows.length || 0,
          updated: item?.updated, error: item?.error, quota: !!item && hasQuota(item.config) }
      })
    }
  }

  async function manage (input) {
    await ready
    if (locked) throw problem(409, '平台凭据读取失败，请检查 Windows 用户权限。')
    const { id, action } = input || {}
    if (typeof id !== 'string' || !Object.hasOwn(platforms, id)) throw problem(400, '未知平台。')
    if (pending.has(id)) throw problem(409, '该平台正在更新，请稍候。')
    const entry = entries.get(id)
    if (action !== 'connect' && !entry) throw problem(404, '请先接入平台。')
    pending.add(id)
    try {
      if (action === 'connect') {
        if (legacyGlobalKro(input)) throw problem(400, '请使用 KroWork 国际版账号登录。')
        const next = { config: validateConfig(input), enabled: true, rows: [] }
        await discover(next, true)
        await commit(id, next)
      } else if (action === 'remove') {
        await commit(id, null)
      } else if (action === 'enabled' && typeof input.enabled === 'boolean') {
        if (input.enabled) await discover(entry, true)
        await commit(id, { ...entry, enabled: input.enabled, pending: null })
      } else if (action === 'refresh' && entry.enabled) {
        await discover(entry, true)
      } else throw problem(400, '操作不可用。')
      return status()
    } finally { pending.delete(id) }
  }

  function lookup (model) {
    const id = idOf(model)
    const entry = entries.get(id)
    const row = entry?.enabled && entry.rows.find(item => item.raw_id === model.slice(id.length + 1))
    return { id, entry, row }
  }

  function supports (model, protocol) {
    if (isAccountModel(model)) return accounts.supports(model, protocol)
    const { row } = lookup(model)
    return !!(row && (row.routes[protocol] || (protocol === 'messages' && row.routes.chat)))
  }

  async function ensure (models, refresh = false) {
    await Promise.all([ensurePlatforms(models, refresh), accounts.ensure(models, refresh)])
  }

  async function ensurePlatforms (models, refresh = false) {
    await ready
    const targets = models ? new Set(models.map(idOf)) : null
    await Promise.all([...entries].map(([id, entry]) => {
      if (entry.enabled && (!targets || targets.has(id))) return discover(entry, refresh).catch(() => {})
    }))
  }

  async function catalog (refresh = false) {
    const [, extra] = await Promise.all([ensurePlatforms(null, refresh), accounts.catalog(refresh)])
    const configured = [...entries].flatMap(([id, entry]) => !entry.enabled ? [] : entry.rows.map(({ routes, ...row }) => {
      const model = id + '/' + row.raw_id
      return { ...row, id: model, region: id, vendor: row.vendor || platforms[id].name,
        protocols: methods.filter(p => supports(model, p)), native: Object.keys(routes),
        responses: !!routes.responses, created_at: new Date(0).toISOString() }
    }))
    return configured.concat(extra)
  }

  async function balance (id) {
    await ready
    const entry = entries.get(id)
    if (!entry?.enabled) throw problem(400, '请先启用此平台。')
    return adapter(entry.config, request).balance()
  }

  async function resolve (model, onAccount) {
    if (isAccountModel(model)) return accounts.resolve(model, onAccount)
    await ensurePlatforms([model])
    const { id, entry, row } = lookup(model)
    if (!row) throw problem(400, entry?.error || '该平台未启用或模型不在当前目录。')
    const client = adapter(entry.config, request)
    return { id, name: platforms[id].name, native: Object.keys(row.routes), raw: row.raw_id,
      send: (protocol, body, signal, version) => client.forward(row, protocol, body, signal, version) }
  }

  async function test (model) {
    const start = Date.now()
    const target = await resolve(model)
    const protocol = target.native[0]
    const prompt = 'Reply OK only.'
    const body = protocol === 'responses'
      ? { input: prompt, max_output_tokens: 128, stream: false }
      : { messages: [{ role: 'user', content: prompt }], max_tokens: 128, stream: false }
    const response = await target.send(protocol, body, AbortSignal.timeout(45000))
    const data = await response.json().catch(() => null)
    const content = data?.output?.flatMap(item => item.content || []) || data?.content
    const reply = data?.choices?.[0]?.message?.content || data?.output_text ||
      (Array.isArray(content) && content.find(block => ['output_text', 'text'].includes(block.type))?.text)
    if (typeof reply !== 'string' || !reply.trim()) throw problem(502, '上游未返回有效文本。')
    return { ok: true, model, region: target.id, protocol, latencyMs: Date.now() - start, reply: reply.slice(0, 80), checkedAt: new Date().toISOString() }
  }
  return { status, manage, catalog, ensure, supports, balance, resolve, test, accounts }
}
