// Shared calculations for the local console. Missing measurements stay unknown.
const ConsoleData = (() => {
  const hour = 3600000
  const sum = values => {
    const known = values.filter(Number.isFinite)
    return known.length ? known.reduce((a, b) => a + b, 0) : null
  }

  function metrics (rows) {
    const good = rows.filter(row => row.ok)
    const delays = good.map(row => row.firstMs).filter(Number.isFinite)
    const timed = good.filter(row => row.outputTokens > 0 && row.ms > 0)
    return {
      count: rows.length,
      success: rows.length ? good.length / rows.length : null,
      first: delays.length ? sum(delays) / delays.length : null,
      // End-to-end throughput includes waiting for the first token.
      speed: timed.length ? 1000 * sum(timed.map(r => r.outputTokens)) / sum(timed.map(r => r.ms)) : null,
      tokens: sum(rows.flatMap(row => [row.inputTokens, row.outputTokens])),
      points: sum(rows.map(row => row.points))
    }
  }

  function dayStart (time, offset = 0) {
    const date = new Date(time)
    date.setHours(0, 0, 0, 0)
    date.setDate(date.getDate() + offset)
    return date.getTime()
  }

  function trend (rows, days, now = Date.now()) {
    const buckets = Array.from({ length: days === 1 ? 24 : days }, (_, i) => {
      const at = days === 1 ? dayStart(now) + i * hour : dayStart(now, i + 1 - days)
      const date = new Date(at)
      const label = days === 1 ? String(i).padStart(2, '0') + ':00' : (date.getMonth() + 1) + '/' + date.getDate()
      return { at, label, count: 0, good: 0 }
    })
    const selected = rows.filter(row => row.at >= buckets[0].at && row.at <= now)
    for (const row of selected) {
      const bucket = buckets.findLast(b => b.at <= row.at)
      bucket.count++
      if (row.ok) bucket.good++
    }
    return { ...metrics(selected), buckets }
  }

  function availability (rows, now) {
    const buckets = Array.from({ length: 24 }, (_, i) => ({ at: now - (24 - i) * hour, count: 0, good: 0 }))
    for (const row of rows) {
      if (row.at < buckets[0].at || row.at > now) continue
      const slot = buckets[Math.min(23, Math.floor((row.at - buckets[0].at) / hour))]
      slot.count++
      if (row.ok) slot.good++
    }
    return buckets
  }

  function indexDay (rows, now = Date.now()) {
    const byId = new Map()
    for (const row of rows) {
      if (row.at < now - 24 * hour || row.at > now) continue
      if (!byId.has(row.model)) byId.set(row.model, [])
      byId.get(row.model).push(row)
    }
    return new Map(Array.from(byId, ([id, list]) => [id, { ...metrics(list), slots: availability(list, now) }]))
  }

  function key (model) {
    // Keep distinct versions, quantizations and provider-qualified IDs separate.
    const raw = (model.raw_id || model.id).trim().toLowerCase()
    return model.region === 'pool' || /^(auto|default|router|free|max-model)$/.test(raw)
      ? 'route:' + model.id : 'model:' + raw
  }

  function market (models, stats, filter, sort) {
    const groups = new Map()
    for (const model of models) {
      const data = stats.get(model.id)
      if (filter === 'free' && model.credit_multiplier !== 0 && model.region !== 'amd') continue
      if (filter === 'tested' && !data?.count) continue
      if (filter === 'stable' && !(data?.success >= 0.95)) continue
      if (filter === 'fast' && !(data?.speed >= 30)) continue
      const id = key(model)
      if (!groups.has(id)) groups.set(id, [])
      groups.get(id).push(model)
    }
    const result = Array.from(groups.values())
    if (sort !== 'default') {
      function rank (model) {
        const value = stats.get(model.id)?.[sort]
        if (value == null) return -Infinity
        return sort === 'first' ? -value : value
      }
      for (const group of result) group.sort((a, b) => rank(b) - rank(a))
      result.sort((a, b) => rank(b[0]) - rank(a[0]))
    }
    return result
  }

  // Display order must not mutate the routing order used by pool/auto.
  function poolIndex (groups, { sort, pins = [], order = [] }) {
    const pinned = new Set(pins)
    const positions = new Map(order.map((id, i) => [id, i]))
    return [...groups].sort((a, b) => {
      const pin = Number(pinned.has(b.id)) - Number(pinned.has(a.id))
      if (pin) return pin
      if (sort === 'name') return a.name.localeCompare(b.name, 'zh-CN', { numeric: true })
      if (sort === 'count') return b.models.length - a.models.length
      return (positions.get(a.id) ?? order.length) - (positions.get(b.id) ?? order.length)
    })
  }

  function expiring (accounts, days, now = Date.now()) {
    const end = days === 0 ? dayStart(now, 1) : now + days * 24 * hour
    return accounts.flatMap(a => (a.expiring || []).filter(e => e.at > now && e.at < end)
      .map(e => ({ ...e, name: a.name, id: a.id }))).sort((a, b) => a.at - b.at)
  }

  function sourceOf (id) {
    const prefix = String(id).split('/')[0]
    if (prefix === 'ext') return 'external'
    return ['cn', 'global'].includes(prefix) ? 'workbuddy' : prefix
  }

  function health (rows) {
    const groups = new Map()
    for (const row of rows) {
      const id = sourceOf(row.model)
      if (!groups.has(id)) groups.set(id, [])
      groups.get(id).push(row)
    }
    return Array.from(groups, ([id, calls]) => {
      const firstSuccess = calls.findIndex(row => row.ok)
      return { id, ...metrics(calls), last: calls[0], failures: firstSuccess < 0 ? calls.length : firstSuccess }
    })
  }
  return { sum, metrics, trend, availability, indexDay, dayStart, key, market, poolIndex, expiring, sourceOf, health }
})()

if (typeof module !== 'undefined') module.exports = ConsoleData
