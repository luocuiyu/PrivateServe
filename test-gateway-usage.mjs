import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { meter, createUsage } from './gateway-usage.mjs'
import { createSourcePoolRouter } from './source-pool.mjs'
import cc from './cc-switch.cjs'

test('SSE accounting assembles fragmented frames, merges Messages usage and ignores unknown fields', () => {
  const tracker = meter(Date.now())
  const source = Buffer.from([
    'data: {"type":"message_start","message":{"usage":{"input_tokens":32,"output_tokens":0}}}',
    'data: {"type":"content_block_delta","delta":{"text":"你好"}}',
    'data: {"type":"message_delta","usage":{"output_tokens":26}}',
    'data: [DONE]'
  ].join('\n\n'))
  for (const byte of source) tracker.chunk(Buffer.from([byte]), true)
  const fields = tracker.finish()
  assert.equal(fields.inputTokens, 32)
  assert.equal(fields.outputTokens, 26)
  assert.equal(fields.failed, false)
  assert.ok(fields.firstMs >= 0)
  const responses = meter(Date.now())
  responses.chunk('data: {"type":"response.completed","response":{"usage":{"input_tokens":2,"output_tokens":3,"points_used":0.12}}}\n\n', true)
  const responseFields = responses.finish()
  assert.deepEqual([responseFields.inputTokens, responseFields.outputTokens], [2, 3])
  assert.equal(Object.hasOwn(responseFields, 'points'), false)
  const incomplete = meter(Date.now())
  incomplete.chunk('data: {"type":"response.failed"}\n', true)
  assert.ok(incomplete.finish().failed)
})

test('usage survives a restart, does not store content, counts a pool only once', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-test-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const history = createUsage(home)
  const res = Object.assign(new EventEmitter(), {
    getHeader () {}, writeHead () {}, end () {}, writableFinished: true, statusCode: 200
  })
  history.observe({ headers: {} }, res, 'chat', 'pool/auto')
  res.trace.model = 'quwork/test'
  res.trace.attempts = 2
  const [live] = history.live()
  assert.equal(live.model, 'quwork/test')
  assert.equal(live.attempts, 2)
  assert.deepEqual(Object.keys(live).sort(), ['attempts', 'model', 'protocol', 'started'])
  res.end(JSON.stringify({ choices: [{ message: { content: 'private content' } }], usage: { prompt_tokens: 23, completion_tokens: 7 } }))
  res.emit('close')
  assert.deepEqual(history.live(), [])
  const { rows } = createUsage(home).history()
  assert.equal(rows.length, 1)
  assert.equal(rows[0].pool, 'pool/auto')
  assert.equal(rows[0].attempts, 2)
  assert.equal(rows[0].outputTokens, 7)
  assert.equal(rows[0].inputTokens, 23)
  assert.equal(Object.hasOwn(rows[0], 'points'), false)
  assert.doesNotMatch(fs.readFileSync(path.join(home, 'gateway-usage.jsonl'), 'utf8'), /private content|choices|message/)
})

test('Responses skips incompatible models before dispatch and never leaves the selected group', async () => {
  const sent = []
  const router = createSourcePoolRouter(async model => {
    sent.push(model)
    return { status: 200, ok: true }
  })
  const settings = { models: ['amd/free'], groups: [
    { id: 'dev', name: 'Dev', models: ['kbot/x', 'quwork/test', 'free-llm/auto'] },
    { id: 'other', name: 'Other', models: ['kilo/free'] }
  ] }
  await assert.rejects(router.groups(settings, 'other', { protocol: 'responses' }), { status: 400 })
  assert.equal(router.status().attempts, 0)
  await router.groups(settings, 'dev', { protocol: 'responses' })
  await router.groups(settings, 'dev', { protocol: 'messages' })
  await router.groups(settings, 'dev', { protocol: 'responses' })
  await router.groups(settings, 'auto', { protocol: 'responses' })
  assert.deepEqual(sent, ['quwork/test', 'kbot/x', 'free-llm/auto', 'quwork/test'])
  assert.equal(cc.provider('codex', 'pool/dev', true).apiFormat, 'openai_responses')
  assert.equal(cc.provider('codex', 'pool/other').apiFormat, 'openai_chat')
})

test('adaptive routing temporarily demotes failed members per protocol, keeping fallback available', async () => {
  let rateLimited = true
  const router = createSourcePoolRouter(async model => model === 'quwork/x' && rateLimited
    ? { ok: false, status: 429 } : { ok: true, status: 200 })
  const models = ['quwork/x', 'free-llm/y']
  const request = { protocol: 'responses', adaptive: true }
  assert.equal((await router(models, 'priority', request)).model, 'free-llm/y')
  assert.deepEqual(router.cooldowns().map(c => [c.protocol, c.model]), [['responses', 'quwork/x']])
  rateLimited = false
  assert.equal((await router(models, 'priority', request)).model, 'free-llm/y')
  assert.equal((await router(models, 'priority', { protocol: 'chat', adaptive: true })).model, 'quwork/x')
  assert.equal((await router(['quwork/x'], 'priority', request)).model, 'quwork/x')
  assert.deepEqual(router.cooldowns(), [])
})
