// Gitee mirrors the exact GitHub installer in numbered parts. Only the publisher
// needs Gitee credentials. The client trusts a signed manifest, not arbitrary links.
const { randomUUID, verify, createHash } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const { once } = require('node:events')
const { pipeline } = require('node:stream/promises')

const publicKey = fs.readFileSync(path.join(__dirname, 'gitee-release.pub'))
const repo = 'luocuiyu/PrivateServe'
const releases = 'https://gitee.com/api/v5/repos/' + repo + '/releases'
const stable = /^(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})$/
const sources = ['auto', 'gitee', 'github']
const installer = version => `PrivateServe-${version}-Setup.exe`
const asset = (version, file) => `https://gitee.com/${repo}/releases/download/v${version}/${file}`

function compare(a, b) {
  const x = a.split('.').map(Number), y = b.split('.').map(Number)
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]
}

function verifyManifest(envelope, version) {
  const data = Buffer.from(envelope.payload, 'base64')
  if (!verify('sha256', data, publicKey, Buffer.from(envelope.signature, 'base64'))) throw Error('Gitee 更新清单签名无效')
  const {version: signed, size, sha512, partSize} = JSON.parse(data)
  if (!stable.test(version) || signed !== version || !Number.isSafeInteger(size) || size < 1 || size > 1024 ** 3 ||
      partSize !== 80 * 1024 ** 2 || !/^[\w+/]{86}==$/.test(sha512)) throw Error('Gitee 更新清单内容无效')
  return {source: 'gitee', version, size, sha512, partSize}
}

async function checkGitee(fetch) {
  const signal = AbortSignal.timeout(10000)
  async function json(url) {
    const response = await fetch(url, {credentials: 'omit', cache: 'no-store', signal})
    if (!response.ok) throw Error('Gitee HTTP ' + response.status)
    return response.json()
  }
  // An upload in progress may already be the "latest" release on Gitee.
  const list = await json(releases + '?direction=desc&per_page=10')
  const release = list.filter(r => r.prerelease === false && r.tag_name?.startsWith('v') && stable.test(r.tag_name.slice(1)))
    .sort((a,b) => compare(b.tag_name.slice(1), a.tag_name.slice(1)))[0]
  if (!release) throw Error('Gitee 暂无正式版')
  const version = release.tag_name.slice(1)
  const info = verifyManifest(await json(asset(version, 'windows-x64.json')), version)
  const names = new Set(release.assets.map(item => item.name))
  for (let i = 1; i <= Math.ceil(info.size / info.partSize); i++) {
    if (!names.has(installer(version) + '.' + String(i).padStart(3, '0'))) throw Error('Gitee 安装包分片不完整')
  }
  return info
}

async function checkGithub(updater) {
  let timer
  try {
    const result = await Promise.race([
      updater.checkForUpdates(),
      new Promise((_, reject) => { timer = setTimeout(() => reject(Error('GitHub 检查超时')), 12000) })
    ])
    const {version, files} = result.updateInfo
    const exe = files.find(f => f.url === installer(version))
    if (!stable.test(version) || !exe?.sha512) throw Error('GitHub 更新清单无效')
    return {source: 'github', version, sha512: exe.sha512, available: result.isUpdateAvailable}
  } finally { clearTimeout(timer) }
}

// Relay only the signed release while electron-updater downloads it. Its NSIS
// pipeline still validates SHA-512, manages its own cache and performs installation.
async function * parts(info, fetch, controller) {
  const hash = createHash('sha512')
  let timer, finalChunk
  const reset = () => {
    clearTimeout(timer)
    timer = setTimeout(() => controller.abort(), 45000)
  }
  try {
    for (let offset = 0, part = 1; offset < info.size; offset += info.partSize, part++) {
      const filename = installer(info.version) + '.' + String(part).padStart(3, '0')
      reset()
      const response = await fetch(asset(info.version, filename), {credentials: 'omit', signal: controller.signal})
      if (response.status !== 200 || !response.body) throw Error('分片下载失败')
      const expected = Math.min(info.partSize, info.size - offset)
      let received = 0
      for await (const chunk of response.body) {
        reset()
        received += chunk.length
        if (received > expected) throw Error('分片超长')
        hash.update(chunk)
        // Don't complete the HTTP response until the assembled file is verified.
        if (offset + received === info.size) finalChunk = chunk
        else yield chunk
      }
      if (received !== expected) throw Error('分片缺失')
    }
    if (hash.digest('base64') !== info.sha512) throw Error('安装包校验失败')
    yield finalChunk
  } finally { clearTimeout(timer) }
}

async function downloadGitee(info, updater, fetch) {
  const prefix = '/' + randomUUID() + '/'
  const controller = new AbortController()
  const file = {url: installer(info.version), size: info.size, sha512: info.sha512}
  const metadata = JSON.stringify({version: info.version, files: [file], path: file.url, sha512: file.sha512})
  let streaming = false
  const server = http.createServer((req, res) => {
    const pathname = req.url.split('?')[0]
    if (req.method === 'GET' && pathname === prefix + 'latest.yml') return res.end(metadata)
    if (req.method !== 'GET' || streaming || pathname !== prefix + file.url) return res.writeHead(404).end()
    streaming = true
    res.writeHead(200, {'Content-Type': 'application/octet-stream', 'Content-Length': file.size})
    res.on('close', () => controller.abort())
    pipeline(parts(info, fetch, controller), res).catch(() => res.destroy())
  })
  server.listen(0, '127.0.0.1')
  try {
    await once(server, 'listening')
    updater.disableDifferentialDownload = true
    updater.setFeedURL({provider: 'generic', url: 'http://127.0.0.1:' + server.address().port + prefix})
    const result = await updater.checkForUpdates()
    if (!result?.isUpdateAvailable || result.updateInfo.version !== info.version) throw Error('版本不适用')
    await updater.downloadUpdate()
  } finally {
    controller.abort()
    server.close()
    server.closeAllConnections()
  }
}

function createUpdates({github, gitee, fetch, current, packaged, preference, notify}) {
  let mode = 'auto', busy, candidates = [], ready
  try {
    const saved = fs.readFileSync(preference, 'utf8').trim()
    if (sources.includes(saved)) mode = saved
  } catch { /* first launch */ }
  let state = {mode, status: packaged ? 'idle' : 'development'}
  const emit = patch => { state = {mode, ...patch}; notify(state) }
  const clients = {gitee, github}
  for (const [source, updater] of Object.entries(clients)) {
    updater.autoDownload = false
    updater.disableWebInstaller = true
    updater.on('download-progress', ({percent, bytesPerSecond, transferred, total}) => {
      if (state.status === 'downloading' && state.source === source) {
        emit({...state, percent, speed: bytesPerSecond, transferred, total})
      }
    })
  }
  function run(task) {
    if (busy) return busy
    if (!packaged || ready) return Promise.resolve(state)
    busy = Promise.resolve().then(task).catch(error => {
      emit({status: 'error', message: error.message})
    }).finally(() => { busy = undefined }).then(() => state)
    return busy
  }
  function check(next) {
    return run(async () => {
      candidates = []
      if (next !== undefined && next !== mode) {
        if (!sources.includes(next)) throw Error('未知更新渠道')
        try { fs.writeFileSync(preference, next) } catch { throw Error('无法保存更新渠道') }
        mode = next
      }
      emit({status: 'checking'})
      const selected = mode === 'auto' ? ['gitee','github'] : [mode]
      const results = await Promise.allSettled(selected.map(s => s === 'gitee' ? checkGitee(fetch) : checkGithub(github)))
      const found = results.filter(r => r.status === 'fulfilled').map(r => r.value)
        .sort((a,b) => compare(b.version, a.version))
      if (!found.length) throw Error('无法获取有效的更新清单，请检查网络或切换渠道。')
      const first = found[0]
      if (found.length === 2 && first.version === found[1].version && first.sha512 !== found[1].sha512) {
        throw Error('两个渠道的安装包校验值不同，已停止更新。')
      }
      candidates = found.filter(item => item.version === first.version && item.available !== false && compare(item.version, current) > 0)
      const source = candidates[0]?.source || first.source
      emit({status: candidates.length ? 'available' : 'latest', version: first.version, source,
        partial: found.length < selected.length})
    })
  }
  function download() {
    if (state.status !== 'available') return busy || Promise.resolve(state)
    return run(async () => {
      for (const [index, info] of candidates.entries()) {
        const {source,version} = info
        for (let attempt = 0; attempt < 2; attempt++) {
          emit({status:'downloading', source, version, retry: attempt > 0, fallback: index > 0})
          try {
            if (source === 'gitee') await downloadGitee(info, gitee, fetch)
            else await github.downloadUpdate()
            ready = clients[source]
            emit({status: 'downloaded', source, version})
            return
          } catch { /* retry once, then only use a matching mirror */ }
        }
      }
      throw Error('下载或校验失败，请重新检查更新或手动下载。')
    })
  }
  return {check, download, state: () => state, install: () => ready?.quitAndInstall()}
}
module.exports = {createUpdates, checkGitee, verifyManifest, downloadGitee}
