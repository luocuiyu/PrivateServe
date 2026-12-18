import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID, randomBytes } from 'node:crypto'
import cc from './cc-switch.cjs'
import { Panel } from './embedded/host.cjs'

const key = {id:randomUUID(), secret:'lmg_'+randomBytes(32).toString('base64url')}

test('CC Switch receives the latest effective theme on connection and while hidden', () => {
  const panel = new Panel({}, {})
  const sent = []
  const socket = {write: line => sent.push(JSON.parse(line))}
  panel.setTheme('light')
  panel.socket = socket
  panel.setTheme('dark')
  // An older panel does not advertise the theme protocol.
  assert.deepEqual(sent, [])
  panel.themeReady = true
  panel.syncTheme()
  panel.setTheme('dark')
  assert.throws(() => panel.setTheme('system'))
  assert.throws(() => panel.setTheme({type:'quit'}))
  panel.layout(null)
  panel.setTheme('light')
  assert.deepEqual(sent, [{type:'theme',value:'dark'}, {type:'hide'}, {type:'theme',value:'light'}])

  panel.socket = null
  panel.setTheme('dark')
  panel.socket = socket
  panel.syncTheme()
  panel.stopping = true
  panel.setTheme('light')
  assert.equal(sent.length, 4)
  assert.deepEqual(sent[3], {type:'theme',value:'dark'})
})

test('CC Switch appearance IPC accepts only local top-level renderer requests and never launches the panel', async () => {
  const handlers = new Map()
  const frame = {url:'http://127.0.0.1:8780/#settings'}
  const manager = cc.register({}, {handle: (name, fn) => handlers.set(name, fn)}, () => ({webContents:{mainFrame:frame}}))
  const set = handlers.get('cc-switch:theme')
  assert.throws(() => set({senderFrame:{...frame}}, 'dark'))
  assert.throws(() => set({senderFrame:frame}, 'invalid'))
  assert.equal(set({senderFrame:frame}, 'light'), undefined)
  frame.url = 'https://example.invalid/'
  assert.throws(() => set({senderFrame:frame}, 'light'))
  await manager.stop()
})

test('CC Switch passes a dedicated gateway key and a model ID without activating the provider', async () => {
  const model = 'ext/team/model+one&enabled=true'
  const start = async (target, params) => {
    const link = new URL('ccswitch://v1/import?' + new URLSearchParams(params))
    assert.equal(link.searchParams.get('endpoint'), 'http://127.0.0.1:8780/v1')
    assert.equal(link.searchParams.get('apiFormat'), 'openai_chat')
    assert.equal(link.searchParams.get('model'), model)
    assert.equal(link.searchParams.get('apiKey'), key.secret)
    assert.deepEqual(link.searchParams.getAll('enabled'), ['false'])
  }
  const result = await cc.sendProvider('test', 'codex', model, start, async () => Response.json({key}))
  assert.equal(result.id, key.id)
  assert.equal(JSON.stringify(result).includes(key.secret), false)
  const claude = cc.provider('claude','pool/auto')
  assert.equal(claude.endpoint, 'http://127.0.0.1:8780')
  assert.equal(claude.sonnetModel, 'pool/auto')
  assert.equal(claude.apiFormat, 'anthropic')
})

test('invalid client and model references are rejected before key creation', async () => {
  let requests = 0
  const request = async () => {requests++}
  for (const [client,model] of [['unknown','pool/auto'],['opencode','{file:secret}'],['codex','test\nmodel']]) {
    await assert.rejects(cc.sendProvider('test',client,model,null,request))
  }
  assert.equal(requests,0)
})

test('a failed launch revokes only the key created by this import', async () => {
  const requests = []
  async function request(url, options) {
    requests.push([options.method, new URL(url).pathname])
    return Response.json({key})
  }
  await assert.rejects(cc.sendProvider('test','claude','pool/auto',async()=>{throw Error('failed')},request), /已撤销/)
  assert.deepEqual(requests,[['POST','/admin/keys'],['DELETE','/admin/keys/'+key.id]])
})
