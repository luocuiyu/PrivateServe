import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { checkGitee, createUpdates, downloadGitee, verifyManifest } from './update-channels.cjs'

// Public signed fixture, copied from Gitee v0.16.1. No publisher secrets in tests.
const signed = {
  "payload": "eyJ2ZXJzaW9uIjoiMC4xNi4xIiwic2l6ZSI6MTQ1NDU1MDkyLCJzaGE1MTIiOiJMb00raUhuTWJ3UDQ3TEp4L0xGbnZrVEdCcys2N3Vzbm10N3hxNTlxY1VpV2sxOEhDL2EvZFZNT0FnQTZBY2ptc2ZjLzFuWnRpTE9HTWttS0ZBMUlpZz09IiwicGFydFNpemUiOjgzODg2MDgwfQ==",
  "signature": "OYhvW9c+S5YV6wDvNP1ieKS+D+bn4D2e+puRJ6fHifuzDaXbDaqRmAeYsU0H4E2XWXrGxpof+Rd0X+XgtW9Bf9YzdFg/PO3hypNbWlVlrbMgYc3Qe60DlefIAzreB1wUlKlCv1QiN4lcFegwY1916rPNwqzEzfRoB4ZiUNjJOa8EC+PTskRAgZlY09ZztSB8ueRIQHkg1ut1+wdzM9pZBGED1rS0v3pnYv9oedzf9d2Y7Y48VGuRjc76h0aCemNCrMTRff24rYISgifz2t1x4fu/FizcmSLjBgE+o+ppWhsXrlj4I2UVhk8c7s/MtmrX2EFHyDMC8Uewb7StQBQmmIn6ViNvxgbkztvwyFq0TdJ02TVxHfWBeeC2zmcWTLUwWnar5b1WguRnir1yJqIlsyhBNhJELKF9/6oyyMz7M7mOLCGTQAVXa6R/V7hRx/x3W0CG7RZmT7FQqenJ+kap636jZD86EHBPjvn0bX/tBEyQbOj6yO5oKD5jIDHocnMP"
}
const version = '0.16.1'
const info = verifyManifest(signed, version)
const release = {
  prerelease: false, tag_name: 'v' + version,
  assets: ['001', '002'].map(part => ({name: 'PrivateServe-0.16.1-Setup.exe.' + part}))
}
const mirror = (list = [release]) => async (url, options) => {
  assert.equal(options.credentials, 'omit')
  return Response.json(url.endsWith('windows-x64.json') ? signed : list)
}

function fixture(t, {current = '0.16.0', remote = version, sha512 = info.sha512, fetch = mirror()} = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'privateserve-test-'))
  t.after(() => rmSync(folder, {recursive:true, force:true}))
  const github = new EventEmitter(), gitee = new EventEmitter(), events = []
  github.checkForUpdates = async () => ({
    isUpdateAvailable: current !== remote,
    updateInfo: {version:remote, files:[{url:'PrivateServe-' + remote + '-Setup.exe', sha512}]}
  })
  const options = {github,gitee,current,fetch,packaged:true,preference:join(folder,'mode'),notify:s => events.push(s)}
  return {github,gitee,events,options,flow:createUpdates(options)}
}

test('Gitee verifies signature, release tag, stable status and complete part list', async () => {
  assert.equal(info.size,145455092)
  const tampered = {...signed, payload:Buffer.from('{"version":"9.0.0"}').toString('base64')}
  assert.throws(() => verifyManifest(tampered, '9.0.0'), /签名/)
  assert.throws(() => verifyManifest(signed, '1.0.0'), /内容/)
  const pending = {...release,prerelease:true,tag_name:'v0.16.2'}
  assert.deepEqual(await checkGitee(mirror([pending,release])),info)
  await assert.rejects(checkGitee(mirror([pending])), /正式版/)
  await assert.rejects(checkGitee(mirror([{...release,assets:release.assets.slice(1)}])), /分片/)
})

test('auto prefers Gitee on ties, chooses newer GitHub and blocks mismatched bytes', async t => {
  const tie = fixture(t)
  assert.equal((await tie.flow.check()).source,'gitee')
  assert.equal((await fixture(t,{remote:'0.17.0'}).flow.check()).source,'github')
  const different = fixture(t,{sha512:'different'}).flow
  assert.equal((await different.check()).status,'error')
  assert.equal((await different.download()).status,'error')
  assert.equal((await fixture(t,{current:version}).flow.check()).status,'latest')
})

test('offline channel is optional in auto, explicit mode persists and never crosses over', async t => {
  const {flow,github,options} = fixture(t)
  github.checkForUpdates = async () => { throw Error('offline') }
  const state = await flow.check()
  assert.equal(state.partial,true)
  assert.equal(state.source,'gitee')
  assert.equal((await flow.check('github')).status,'error')
  assert.equal(createUpdates(options).state().mode,'github')
  assert.equal((await flow.check('https://example.com')).status,'error')
  assert.equal((await flow.check('gitee')).source,'gitee')
  assert.equal((await fixture(t,{fetch:async()=>Response.error()}).flow.check()).source,'github')
})

test('only the confirmed identical installer is eligible for download fallback', async t => {
  const {flow,github,gitee,events} = fixture(t)
  let attempts = 0, downloads = 0, installs = 0
  gitee.setFeedURL = () => { attempts++; throw Error('offline') }
  github.downloadUpdate = async () => { downloads++ }
  github.quitAndInstall = () => { installs++ }
  await flow.check()
  const [a,b] = await Promise.all([flow.download(),flow.download()])
  assert.deepEqual(a,b)
  assert.equal(a.status,'downloaded')
  assert.equal(a.source,'github')
  assert.equal(attempts,2)
  assert.equal(downloads,1)
  assert.ok(events.some(s => s.fallback))
  await flow.check('gitee')
  flow.install()
  assert.equal(installs,1)
})

test('a stale mirror cannot be used to downgrade after a download failure', async t => {
  const {flow,github,gitee} = fixture(t,{remote:'0.17.0'})
  let used = false
  github.downloadUpdate = async () => { throw Error('offline') }
  gitee.setFeedURL = () => { used = true }
  await flow.check()
  assert.equal((await flow.download()).status,'error')
  assert.equal(used,false)
})

test('loopback feed limits paths, concatenates in order and closes after transfer', async () => {
  const bytes = Buffer.from('test-data')
  const sha512 = createHash('sha512').update(bytes).digest('base64')
  const meta = {...info,sha512,partSize:5,size:bytes.length}
  let base, file
  const updater = {
    setFeedURL: options => { base = options.url },
    async checkForUpdates() {
      assert.equal((await fetch(base+'unknown')).status,404)
      const updateInfo = await (await fetch(base+'latest.yml?noCache=1')).json()
      file = updateInfo.files[0]
      return {isUpdateAvailable:true,updateInfo}
    },
    async downloadUpdate() {
      assert.equal(file.sha512,sha512)
      const data = await (await fetch(base+file.url)).arrayBuffer()
      assert.deepEqual(Buffer.from(data),bytes)
    }
  }
  const get = async url => new Response(url.endsWith('.001') ? bytes.subarray(0,5) : bytes.subarray(5))
  await downloadGitee(meta,updater,get)
  await assert.rejects(fetch(base+'latest.yml'))
  await assert.rejects(downloadGitee(meta,updater,async () => new Response('x')))
  await assert.rejects(downloadGitee(meta,updater,async url => new Response(url.endsWith('.001') ? 'test-' : 'fake')))
})
