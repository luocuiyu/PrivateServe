import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { StringDecoder } from 'node:string_decoder'

const retention = 30 * 86400000
const limit = 10000
const maxFrame = 2 * 1024 * 1024

function metric (value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

// Parse completed SSE frames or a bounded JSON response without changing the wire data.
export function meter (started) {
  const decoder = new StringDecoder()
  const fields = { inputTokens: null, outputTokens: null, points: null, firstMs: null, failed: false }
  let pending = '', skipping = false, streaming = false
  function read (text) {
    let data
    try { data = JSON.parse(text) } catch { return }
    if (!data || typeof data !== 'object') return
    if (data.error || ['error', 'response.failed', 'response.incomplete'].includes(data.type)) fields.failed = true
    const usage = data.usage || data.response?.usage || data.message?.usage
    if (usage) {
      fields.inputTokens = metric(usage.input_tokens ?? usage.prompt_tokens) ?? fields.inputTokens
      fields.outputTokens = metric(usage.output_tokens ?? usage.completion_tokens) ?? fields.outputTokens
      fields.points = metric(usage.points_used ?? usage.credits_used) ?? fields.points
    }
    const delta = data.choices?.[0]?.delta
    if (fields.firstMs === null && !fields.failed && (!streaming ||
       delta?.content || delta?.tool_calls || delta?.reasoning_content ||
       data.type === 'content_block_delta' || /^response\..+\.delta$/.test(data.type))) {
      fields.firstMs = Date.now() - started
    }
  }
  function line (value) {
    if (!skipping && value.startsWith('data:')) read(value.slice(5).trim())
    skipping = false
  }
  function chunk (value, sse) {
    if (!value || (skipping && !sse)) return
    streaming = sse
    const text = typeof value === 'string' ? value : decoder.write(Buffer.from(value))
    pending += text
    if (streaming) {
      const lines = pending.split('\n')
      pending = lines.pop()
      for (const item of lines) line(item)
    }
    if (pending.length > maxFrame) { pending = ''; skipping = true }
  }
  function finish () {
    pending += decoder.end()
    if (streaming) line(pending)
    else if (!skipping) read(pending)
    pending = ''
    return fields
  }
  return { chunk, finish }
}

export function createUsage (directory) {
  const file = path.join(directory, 'gateway-usage.jsonl')
  const rows = []
  const internal = new Map()
  const active = new Map()
  let stored = 0, writable = true
  try {
    fs.mkdirSync(directory, { recursive: true })
    if (fs.existsSync(file)) {
      for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
        if (!line) continue
        stored++
        try {
          const row = JSON.parse(line)
          if (row?.at >= Date.now() - retention && typeof row.model === 'string') rows.push(row)
        } catch { /* Ignore a partial write on shutdown. */ }
      }
      if (rows.length > limit) rows.splice(0, rows.length - limit)
    }
  } catch { writable = false }

  function compact () {
    const temp = file + '.tmp'
    fs.writeFileSync(temp, rows.map(row => JSON.stringify(row) + '\n').join(''), { mode: 0o600 })
    fs.renameSync(temp, file)
    stored = rows.length
  }

  function prune () {
    const threshold = Date.now() - retention
    while (rows.length && (rows[0].at < threshold || rows.length > limit)) rows.shift()
  }

  if (writable && stored > rows.length) {
    try { compact() } catch { writable = false }
  }

  function save (row) {
    rows.push(row)
    prune()
    if (!writable) return
    try {
      if (stored >= limit + 500 || stored > rows.length + 500) compact()
      else {
        fs.appendFileSync(file, JSON.stringify(row) + '\n', { mode: 0o600 })
        stored++
      }
    } catch { writable = false }
  }

  // Pool calls loop through the local gateway. Share the same per-request metadata
  // using a one-time ID so only the outer HTTP response contributes to statistics.
  async function attempt (trace, model, dispatch) {
    const id = randomUUID()
    trace.model = model
    trace.account = null
    trace.attempts++
    internal.set(id, trace)
    try { return await dispatch(id) } finally { internal.delete(id) }
  }

  function observe (req, res, protocol, model) {
    const id = req.headers['x-privateserve-attempt']
    if (internal.has(id)) {
      res.trace = internal.get(id)
      internal.delete(id)
      return
    }
    const started = Date.now()
    const reader = meter(started)
    const trace = res.trace = { model, account: null, attempts: 0 }
    active.set(trace, { started, protocol })
    const inspect = value => {
      if (typeof value === 'string' || value instanceof Uint8Array) {
        reader.chunk(value, String(res.getHeader('content-type') || '').includes('text/event-stream') || Boolean(res.isSSE))
      }
    }
    const { writeHead, write, end } = res
    res.writeHead = function (status, ...args) {
      const headers = args.at(-1)
      res.isSSE = String(headers?.['Content-Type'] || headers?.['content-type'] || '').includes('text/event-stream')
      return writeHead.call(this, status, ...args)
    }
    res.write = function (value, ...args) { inspect(value); return write.call(this, value, ...args) }
    res.end = function (value, ...args) { inspect(value); return end.call(this, value, ...args) }
    res.once('close', () => {
      active.delete(trace)
      const result = reader.finish()
      const status = res.writableFinished ? res.statusCode : 499
      const ok = status >= 200 && status < 300 && !result.failed
      save({
        at: Date.now(), protocol, model: String(trace.model || '').slice(0, 200),
        pool: model?.startsWith?.('pool/') ? model.slice(0, 150) : null, account: trace.account,
        attempts: trace.attempts || (model?.startsWith?.('pool/') ? 0 : 1),
        ok, status, ms: Date.now() - started, firstMs: ok ? result.firstMs : null,
        inputTokens: result.inputTokens, outputTokens: result.outputTokens, points: result.points
      })
    })
  }

  function history () {
    prune()
    return { rows: rows.slice().reverse(), writable }
  }
  function live () {
    return Array.from(active, ([trace, meta]) => ({
      ...meta, model: String(trace.model || '').slice(0, 200), attempts: trace.attempts || 1
    }))
  }
  return { observe, attempt, history, live }
}
