export function normalizePoolModels (models, limit = 12) {
  if (!Array.isArray(models)) throw new Error('请选择至少一个上游模型。')
  const unique = [...new Set(models)]
  if (!unique.length || unique.length > limit || unique.some(id => typeof id !== 'string' || id.length > 150 || !/^[a-z0-9-]+\/.+/i.test(id) || id.startsWith('pool/'))) {
    throw new Error(`模型池需要 1–${limit} 个有效的上游模型 ID，不能包含模型池自身。`)
  }
  return unique
}

export function normalizePoolGroups (groups) {
  if (!Array.isArray(groups) || groups.length > 8) throw new Error('模型池最多支持 8 个自定义分组。')
  const seen = new Set()
  return groups.map(group => {
    const id = String(group?.id || '').trim().toLowerCase()
    const name = String(group?.name || '').trim()
    if (!/^[a-z][a-z0-9-]{1,31}$/.test(id) || id === 'auto' || seen.has(id)) throw new Error('分组 ID 无效或重复。')
    if (!name || name.length > 40) throw new Error('分组名称需为 1–40 个字符。')
    seen.add(id)
    return { id, name, models: group.models?.length ? normalizePoolModels(group.models) : [] }
  })
}

export function supportsResponses (id) {
  return /^(quwork|free-llm)\/.+/.test(id)
}

export function createSourcePoolRouter (send, compatible = (model, protocol) => protocol !== 'responses' || supportsResponses(model)) {
  const cooldowns = new Map()
  const cursors = new Map()
  const groupCursors = new Map()
  const nextGroup = new Map()
  let last = null

  async function route (models, strategy, body, signal, routeId = 'auto', limit = 12) {
    const targets = normalizePoolModels(models, limit)
    const protocol = body?.protocol || 'chat'
    const key = protocol + ':' + routeId
    const cursor = cursors.get(key) || 0
    const start = strategy === 'round-robin' ? cursor % targets.length : 0
    if (strategy === 'round-robin') cursors.set(key, cursor + 1)
    const order = [...targets.slice(start), ...targets.slice(0, start)]
    const now = Date.now()
    for (const [key, until] of cooldowns) if (until <= now) cooldowns.delete(key)
    const cooling = model => cooldowns.has(protocol + ':' + model)
    const failures = []
    // Preserve configured order. Recently failing sources become last resorts.
    const ranked = body?.adaptive ? [...order.filter(model => !cooling(model)), ...order.filter(cooling)] : order
    for (const model of ranked) {
      signal?.throwIfAborted()
      const source = protocol + ':' + model
      const deadline = new AbortController()
      const timer = setTimeout(() => deadline.abort(), 45000)
      timer.unref()
      try {
        const attemptSignal = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal
        const response = await send(model, body, attemptSignal)
        if (response.ok) {
          cooldowns.delete(source)
          last = { model, protocol, at: Date.now(), attempts: failures.length + 1, failures }
          return { response, model, attempts: failures.length + 1 }
        }
        if (response.status === 429 || response.status >= 500) cooldowns.set(source, Date.now() + 60000)
        failures.push({ model, status: response.status })
        await response.body?.cancel().catch(() => {})
      } catch (error) {
        if (signal?.aborted) throw error
        cooldowns.set(source, Date.now() + 60000)
        failures.push({ model, status: deadline.signal.aborted ? 504 : 502 })
      } finally {
        // The deadline applies to headers only. Leave active SSE streams alone.
        clearTimeout(timer)
      }
    }
    last = { model: null, protocol, at: Date.now(), attempts: failures.length, failures }
    throw Object.assign(new Error(`模型池所有上游均不可用：${failures.map(item => `${item.model} HTTP ${item.status}`).join('；')}`), { status: 502 })
  }

  route.groups = async (settings, groupId, body, signal) => {
    const named = normalizePoolGroups(settings.groups || [])
    const protocol = body?.protocol || 'chat'
    const configured = [...(settings.models?.length ? [{ id: 'default', models: normalizePoolModels(settings.models) }] : []), ...named]
    const requested = groupId === 'auto' ? configured : named.filter(group => group.id === groupId)
    if (!requested.some(group => group.models.length)) throw Object.assign(new Error('该模型分组不存在或尚未添加模型。'), { status: 400 })
    const groups = requested.map(group => ({
      ...group, models: group.models.filter(model => compatible(model, protocol))
    })).filter(group => group.models.length)
    if (!groups.length) {
      last = { model: null, protocol, at: Date.now(), attempts: 0, failures: [] }
      const label = { chat: 'Chat', messages: 'Messages', responses: 'Responses' }[protocol]
      throw Object.assign(new Error('此模型池没有支持 ' + label + ' 的成员。'), { status: 400 })
    }
    if (groupId !== 'auto') return route(groups[0].models, 'round-robin', body, signal, groupId)
    if (!named.length) return route(groups[0].models, settings.strategy, body, signal, 'auto')
    const index = nextGroup.get(protocol) || 0
    const start = settings.strategy === 'round-robin' ? index % groups.length : 0
    if (settings.strategy === 'round-robin') nextGroup.set(protocol, index + 1)
    const orderedGroups = [...groups.slice(start), ...groups.slice(0, start)]
    const order = orderedGroups.flatMap(group => {
      const key = protocol + ':' + group.id
      const cursor = groupCursors.get(key) || 0
      groupCursors.set(key, cursor + 1)
      const index = cursor % group.models.length
      return [...group.models.slice(index), ...group.models.slice(0, index)]
    })
    return route([...new Set(order)], 'priority', body, signal, 'auto', 108)
  }

  route.status = () => last
  route.cooldowns = () => Array.from(cooldowns, ([key, until]) => ({
    protocol: key.split(':', 1)[0], model: key.slice(key.indexOf(':') + 1), until
  })).filter(item => item.until > Date.now())
  return route
}
