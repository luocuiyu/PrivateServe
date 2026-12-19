import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import data from './workspace-data.js'

const now = new Date(2026, 11, 17, 10, 0).getTime()
const hour = 3600000
const calls = [
  { at: now, model: 'global/a', ok: false, status: 429, ms: 100 },
  { at: now - hour, model: 'cn/a', ok: true, firstMs: 0, inputTokens: 5, outputTokens: 100, ms: 2000 },
  { at: now - hour * 24, model: 'quwork/a', ok: true, firstMs: 123, outputTokens: 7, ms: 2000 },
  { at: now - hour * 24 - 1, model: 'cn/a', ok: false }
]

test('trend uses calendar boundaries, preserves zero and ignores unknown metrics', () => {
  const today = data.trend(calls, 1, now)
  assert.equal(today.buckets.length, 24)
  assert.equal(today.buckets[10].count, 1)
  assert.equal(today.success, 0.5)
  assert.equal(today.first, 0)
  assert.equal(today.tokens, 105)
  assert.equal(today.speed, 50)
  assert.equal(Object.hasOwn(today, 'points'), false)
  assert.equal(data.trend(calls, 7, now).count, 4)
  assert.equal(data.trend([], 30, now).buckets.length, 30)
  assert.equal(data.metrics([]).success, null)
})

test('availability is isolated by route and uses 24 trailing hours', () => {
  const stats = data.indexDay(calls, now)
  assert.equal(stats.get('cn/a').count, 1)
  assert.equal(stats.get('cn/a').slots[23].good, 1)
  assert.equal(stats.get('quwork/a').slots[0].count, 1)
  assert.equal(stats.get('global/a').success, 0)
  assert.equal(stats.get('global/a').slots[0].count, 0)
  assert.equal(data.health(calls)[0].failures, 1)
  assert.equal(data.sourceOf('ext/one/model'), 'external')
})

test('market preserves route IDs, filters before grouping, ranks measured routes first', () => {
  const models = ['quwork/a','cn/a','global/a','quwork/a-v2','pool/a'].map(id => ({
    id, region: id.split('/')[0], raw_id: id.split('/')[1], credit_multiplier: id === 'global/a' ? 0 : null
  }))
  const stats = data.indexDay(calls, now)
  const groups = data.market(models, stats, 'all', 'speed')
  assert.equal(groups.length, 3)
  assert.deepEqual(groups[0].map(m => m.id), ['cn/a','quwork/a','global/a'])
  assert.deepEqual(data.market(models, stats, 'free', 'default').flat(), [models[2]])
  assert.deepEqual(data.market(models, stats, 'fast', 'default').flat(), [models[1]])
  assert.equal(data.market(models, stats, 'stable', 'default').flat().length, 2)
})

test('pool sorting pins selected groups and leaves dispatch order unchanged', () => {
  const rows = [{ id: 'first', name: 'Pool 10', models: [] }, { id: 'second', name: 'Pool 2', models: [1, 2] }, { id: '', name: 'Default', models: [3] }]
  const order = prefs => data.poolIndex(rows, prefs).map(g => g.id)
  assert.deepEqual(order({ sort: 'name', pins: [''] }), ['', 'second', 'first'])
  assert.deepEqual(order({ sort: 'count' }), ['second', '', 'first'])
  assert.deepEqual(order({ sort: 'manual', order: ['second','first'], pins: ['first','second'] }), ['second', 'first', ''])
  assert.deepEqual(rows.map(g => g.id), ['first','second',''])
})

test('expiry distinguishes today, rolling windows and unknown or expired grants', () => {
  const accounts = [{ id: 'one', expiring: [0,1,16,100,300].map(n => ({ at: now + n * hour, amount: n })) }, { id: 'two' }]
  assert.deepEqual(data.expiring(accounts, 0, now).map(e => e.amount), [1])
  assert.deepEqual(data.expiring(accounts, 3, now).map(e => e.amount), [1,16])
  assert.deepEqual(data.expiring(accounts, 7, now).map(e => e.amount), [1,16,100])
  assert.equal(data.expiring(accounts, 30, now).length, 4)
})

test('guide destinations, source tabs and copy targets exist in the workspace', () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8')
  const guide = html.match(/<section [^>]*id="guide"[^>]*>([\s\S]*?)<\/main>/)?.[1]
  assert.ok(guide)
  const values = (text, pattern) => new Set(Array.from(text.matchAll(pattern), m => m[1]))
  const views = values(html, /<section class="view[^"]*" id="([^"]+)"/g)
  const links = values(guide, /href="#([^"]+)"/g)
  for (const id of ['sources', 'models', 'switch', 'keys', 'usage']) assert.ok(links.has(id), id)
  for (const id of links) assert.ok(views.has(id), id)
  assert.deepEqual(values(guide, /data-source-tab="([^"]+)"/g), values(html, /data-source-view="([^"]+)"/g))
  const targets = values(guide, /data-copy="([^"]+)"/g)
  assert.deepEqual(targets, new Set(['guide-openai-url', 'guide-anthropic-url']))
  for (const id of targets) assert.ok(guide.includes(`id="${id}"`), id)
})
