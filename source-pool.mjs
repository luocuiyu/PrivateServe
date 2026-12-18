export function normalizePoolModels (models) {
  if (!Array.isArray(models)) throw new Error('请选择至少一个上游模型。')
  const unique = [...new Set(models)]
  if (!unique.length || unique.some(id => typeof id !== 'string' || id.length > 150 || !/^[a-z0-9-]+\/.+/i.test(id) || /^pool\//i.test(id))) {
    throw new Error('模型池需要至少一个有效的上游模型 ID，不能包含模型池自身。')
  }
  return unique
}

// The local protocol adapters also report connection failures as 502 and timeouts as 504.
const conditions = new Map([
  [401, 'auth'], [403, 'auth'], [402, 'quota'], [404, 'missing'], [429, 'rate'],
  [408, 'timeout'], [504, 'timeout'], [502, 'network']
])
const allowed = new Set([...conditions.values(), 'server', 'other'])
function normalizeFailover (policy) {
  if (!policy || !['priority', 'round-robin'].includes(policy.strategy) ||
      !Array.isArray(policy.conditions) || policy.conditions.some(item => !allowed.has(item))) {
    throw new Error('请选择有效的组内调用顺序和故障切换条件。')
  }
  const { strategy, maxSwitches, timeoutSeconds = 45 } = policy
  if (maxSwitches !== null && (!Number.isSafeInteger(maxSwitches) || maxSwitches < 0)) {
    throw new Error('最大切换次数必须为非负整数，留空表示尝试一轮。')
  }
  if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 600) {
    throw new Error('单次等待时间须为 1 到 600 秒的整数。')
  }
  return { strategy, maxSwitches, timeoutSeconds, conditions: [...new Set(policy.conditions)] }
}

export function normalizePoolGroups (groups) {
  if (!Array.isArray(groups)) throw new Error('模型分组格式无效。')
  const seen = new Set()
  return groups.map(group => {
    const id = String(group?.id || '').trim().toLowerCase()
    const name = String(group?.name || '').trim()
    if (!/^[a-z][a-z0-9-]{1,31}$/.test(id) || id === 'auto' || seen.has(id)) throw new Error('分组 ID 无效或重复。')
    if (!name || name.length > 40) throw new Error('分组名称需为 1–40 个字符。')
    seen.add(id)
    const normalized = { id, name, models: group.models?.length ? normalizePoolModels(group.models) : [] }
    if (group.failover !== undefined) normalized.failover = normalizeFailover(group.failover)
    return normalized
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

  async function route (models, strategy, body, signal, routeId = 'auto', policy) {
    const targets = normalizePoolModels(models)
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
    // Explicit group order is independent of pool/auto and its shared cooldown list.
    const ranked = !policy && body?.adaptive ? [...order.filter(model => !cooling(model)), ...order.filter(cooling)] : order
    const budget = policy?.maxSwitches ?? ranked.length - 1
    let reason = '组内可用线路已全部尝试'
    for (const model of ranked) {
      signal?.throwIfAborted()
      const source = protocol + ':' + model
      const deadline = new AbortController()
      const timer = setTimeout(() => deadline.abort(), (policy?.timeoutSeconds ?? 45) * 1000)
      timer.unref()
      let status
      try {
        const attemptSignal = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal
        const response = await send(model, body, attemptSignal)
        if (response.ok) {
          cooldowns.delete(source)
          last = { routeId, model, protocol, at: Date.now(), attempts: failures.length + 1, failures }
          return { response, model, attempts: failures.length + 1 }
        }
        status = response.status
        await response.body?.cancel().catch(() => {})
      } catch (error) {
        if (signal?.aborted) throw error
        status = deadline.signal.aborted || error.name === 'TimeoutError' ? 504 : 502
      } finally {
        // The deadline applies to headers only. Leave active SSE streams alone.
        clearTimeout(timer)
      }
      signal?.throwIfAborted()
      if (status === 429 || status >= 500) cooldowns.set(source, Date.now() + 60000)
      failures.push({ model, status })
      const condition = conditions.get(status) || (status >= 500 ? 'server' : 'other')
      if (policy && !policy.conditions.includes(condition)) {
        reason = '未命中切换条件'
        break
      }
      if (failures.length > budget && failures.length < ranked.length) {
        reason = '已达到最大切换次数'
        break
      }
    }
    last = { routeId, model: null, protocol, at: Date.now(), attempts: failures.length, failures, reason }
    const status = failures.at(-1).status
    const detail = failures.slice(-5).map(item => `${item.model} HTTP ${item.status}`).join('；')
    throw Object.assign(new Error(`pool/${routeId} ${reason}，共尝试 ${failures.length} 次。${detail}`),
      { status: policy && status >= 400 && status < 600 ? status : 502 })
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
      last = { routeId: groupId, model: null, protocol, at: Date.now(), attempts: 0, failures: [] }
      const label = { chat: 'Chat', messages: 'Messages', responses: 'Responses' }[protocol]
      throw Object.assign(new Error('此模型池没有支持 ' + label + ' 的成员。'), { status: 400 })
    }
    if (groupId !== 'auto') {
      const { models, failover } = groups[0]
      return route(models, failover?.strategy || 'round-robin', body, signal, groupId, failover)
    }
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
    return route(order, 'priority', body, signal, 'auto')
  }

  route.status = () => last
  route.cooldowns = () => Array.from(cooldowns, ([key, until]) => ({
    protocol: key.split(':', 1)[0], model: key.slice(key.indexOf(':') + 1), until
  })).filter(item => item.until > Date.now())
  return route
}
