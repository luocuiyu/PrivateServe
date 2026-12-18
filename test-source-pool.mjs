import assert from 'node:assert/strict'
import test from 'node:test'
import { createSourcePoolRouter, normalizePoolModels, normalizePoolGroups } from './source-pool.mjs'

test('source pool refuses recursion and duplicate entries', () => {
  assert.deepEqual(normalizePoolModels(['kilo/free', 'kilo/free', 'amd/Qwen']), ['kilo/free', 'amd/Qwen'])
  assert.throws(() => normalizePoolModels(['pool/auto']), /不能包含模型池自身/)
  assert.throws(() => normalizePoolModels([]), /至少一个/)
})

test('source pool falls back and rotates the starting model', async () => {
  const used = []
  const route = createSourcePoolRouter(async model => {
    used.push(model)
    return model === 'kilo/free'
      ? { ok: false, status: 429, text: async () => 'rate limit' }
      : { ok: true, status: 200 }
  })
  const models = ['kilo/free', 'amd/Qwen']
  assert.equal((await route(models, 'round-robin', {})).model, 'amd/Qwen')
  assert.deepEqual(used, ['kilo/free', 'amd/Qwen'])
  assert.equal(route.status().attempts, 2)
  assert.equal((await route(models, 'round-robin', {})).model, 'amd/Qwen')
  assert.deepEqual(used, ['kilo/free', 'amd/Qwen', 'amd/Qwen'])
})

test('source pool reports upstream failure as gateway error', async () => {
  const route = createSourcePoolRouter(async () => ({ ok: false, status: 401, text: async () => 'upstream denied' }))
  await assert.rejects(route(['amd/one', 'amd/two'], 'priority', {}), error => error.status === 502 && error.message.includes('amd/two HTTP 401'))
  assert.equal(route.status().attempts, 2)
})

test('named groups rotate independently and pool/auto can fall through groups', async () => {
  const used = []
  const route = createSourcePoolRouter(async model => {
    used.push(model)
    return model.startsWith('amd/') ? { ok: false, status: 429, text: async () => 'limited' } : { ok: true, status: 200 }
  })
  const settings = { models: [], strategy: 'priority', groups: [{ id: 'code', name: '编程', models: ['amd/one', 'amd/two'] }, { id: 'chat', name: '对话', models: ['ext/mock/chat'] }] }
  assert.equal((await route.groups(settings, 'auto', {})).model, 'ext/mock/chat')
  assert.deepEqual(used, ['amd/one', 'amd/two', 'ext/mock/chat'])
  used.length = 0
  assert.equal((await route.groups(settings, 'auto', {})).model, 'ext/mock/chat')
  assert.deepEqual(used, ['amd/two', 'amd/one', 'ext/mock/chat'])
  const healthy = createSourcePoolRouter(async model => ({ ok: true, status: 200, model }))
  assert.equal((await healthy.groups({ groups: [{ id: 'code', name: '编程', models: ['amd/one', 'amd/two'] }] }, 'code', {})).model, 'amd/one')
  assert.equal((await healthy.groups({ groups: [{ id: 'code', name: '编程', models: ['amd/one', 'amd/two'] }] }, 'code', {})).model, 'amd/two')
})

test('group configuration rejects duplicate ids and recursive members', () => {
  assert.throws(() => normalizePoolGroups([{ id: 'code', name: '甲', models: [] }, { id: 'code', name: '乙', models: [] }]), /重复/)
  assert.throws(() => normalizePoolGroups([{ id: 'code', name: '甲', models: ['pool/auto'] }]), /不能包含模型池自身/)
})

test('pool/auto accepts more than twelve models across separate groups', async () => {
  const route = createSourcePoolRouter(async () => ({ ok: true, status: 200 }))
  const settings = { models: Array.from({ length: 12 }, (_, index) => `amd/base-${index}`), groups: [{ id: 'extra', name: '扩展', models: ['ext/mock/extra'] }], strategy: 'round-robin' }
  assert.equal((await route.groups(settings, 'auto', {})).model, 'amd/base-0')
  assert.equal((await route.groups(settings, 'auto', {})).model, 'ext/mock/extra')
})

const policy = { strategy: 'priority', maxSwitches: 1, conditions: ['rate', 'timeout'] }
function settingsFor (failover, members = ['amd/a', 'amd/b', 'amd/c']) {
  return { models: ['amd/default'], groups: [
    { id: 'group-1', name: '测试', models: members, failover },
    { id: 'group-2', name: '其他组', models: ['amd/outside'] }
  ] }
}

test('group configuration validates policies and removes the old 8/12/108 limits', async () => {
  for (const invalid of [{ maxSwitches: -1 }, { maxSwitches: 1.2 }, { maxSwitches: '2' },
    { conditions: ['unknown'] }, { conditions: null }, { strategy: 'unknown' }, { timeoutSeconds: 0 }, { timeoutSeconds: 601 }]) {
    assert.throws(() => normalizePoolGroups(settingsFor({ ...policy, ...invalid }).groups))
  }
  const groups = Array.from({ length: 9 }, (_, i) => ({
    id: 'group-' + i, name: '组' + i, models: Array.from({ length: 13 }, (_, j) => 'amd/' + i + '-' + j)
  }))
  const route = createSourcePoolRouter(async model => ({ ok: model === 'amd/8-12', status: 503 }))
  assert.equal((await route.groups({ groups }, 'auto', {})).attempts, 117)
  assert.equal((await route.groups({ groups }, 'group-8', {})).attempts, 13)
})

test('a switch excludes the first call, never repeats a model or spills into other groups', async () => {
  for (const [maxSwitches, count] of [[0, 1], [1, 2], [2, 3], [99, 3], [null, 3]]) {
    const sent = []
    const route = createSourcePoolRouter(async model => { sent.push(model); return { ok: false, status: 429 } })
    const settings = settingsFor({ ...policy, maxSwitches }, ['amd/a','amd/b','amd/a','amd/c'])
    await assert.rejects(route.groups(settings, 'group-1', {}), { status: 429 })
    assert.deepEqual(sent, ['amd/a', 'amd/b', 'amd/c'].slice(0, count))
    assert.equal(route.status().routeId, 'group-1')
    assert.equal(route.status().attempts, count)
  }
})

test('only checked failures trigger another model and each failure is evaluated separately', async () => {
  for (const [status, condition] of [[401,'auth'], [403,'auth'], [402,'quota'], [404,'missing'], [408,'timeout'],
    [504,'timeout'], [429,'rate'], [502,'network'], [503,'server'], [400,'other']]) {
    const route = createSourcePoolRouter(async model => ({ ok: model === 'amd/b', status }))
    await assert.rejects(route.groups(settingsFor({ ...policy, conditions: [] }), 'group-1', {}), { status })
    assert.equal(route.status().attempts, 1)
    const settings = settingsFor({ ...policy, conditions: [condition] })
    assert.equal((await route.groups(settings, 'group-1', { adaptive: true })).attempts, 2)
  }
  const route = createSourcePoolRouter(async model => ({ ok: model === 'amd/c', status: model === 'amd/a' ? 429 : 400 }))
  await assert.rejects(route.groups(settingsFor({ ...policy, maxSwitches: null }), 'group-1', {}), { status: 400 })
  assert.equal(route.status().attempts, 2)
})

test('named group cursors stay independent and ignore incompatible members before counting switches', async () => {
  const route = createSourcePoolRouter(async model => ({ ok: model !== 'quwork/a', status: 429 }))
  const settings = settingsFor({ ...policy, strategy: 'round-robin' }, ['quwork/a', 'amd/b', 'quwork/c'])
  const responses = { protocol: 'responses' }
  assert.equal((await route.groups(settings, 'group-1', responses)).attempts, 2)
  assert.equal((await route.groups(settings, 'group-1', responses)).attempts, 1)
  assert.equal((await route.groups(settings, 'group-1', {})).model, 'amd/b')
  assert.equal((await route.groups(settings, 'group-2', {})).model, 'amd/outside')
})

test('network failures and header timeouts honor policy, caller cancellation never switches', async () => {
  const network = createSourcePoolRouter(async model => {
    if (model === 'amd/a') throw new Error('offline')
    return { ok: true }
  })
  await assert.rejects(network.groups(settingsFor(policy), 'group-1', {}), { status: 502 })
  assert.equal((await network.groups(settingsFor({ ...policy, conditions: ['network'] }), 'group-1', {})).attempts, 2)
  const sent = []
  const route = createSourcePoolRouter(async (model, body, signal) => {
    sent.push(model)
    if (model !== 'amd/a') return { ok: true }
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, 3000)
      signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason) }, { once: true })
    })
    return { ok: true }
  })
  const settings = settingsFor({ ...policy, timeoutSeconds: 1 })
  assert.equal((await route.groups(settings, 'group-1', {})).model, 'amd/b')
  assert.equal(route.status().failures[0].status, 504)
  const cancel = new AbortController()
  const pending = route.groups(settings, 'group-1', {}, cancel.signal)
  cancel.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.deepEqual(sent, ['amd/a','amd/b','amd/a'])
})
