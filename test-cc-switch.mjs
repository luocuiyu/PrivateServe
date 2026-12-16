import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID, randomBytes } from 'node:crypto'
import cc from './cc-switch.cjs'

const key = {id:randomUUID(), secret:'lmg_'+randomBytes(32).toString('base64url')}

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
