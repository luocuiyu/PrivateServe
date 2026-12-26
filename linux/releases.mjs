import { readFileSync } from 'node:fs'

const repo = 'luocuiyu/PrivateServe'
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)))
export const version = pkg.version
export const preview = pkg.linuxPreview ?? 2
const host = 'https://github.com/' + repo + '/releases/'
export function selectRelease (edition, rows) {
  if (!['Server', 'Desktop', 'Docker'].includes(edition)) throw Error('Invalid Linux edition')
  const pattern = edition === 'Docker'
    ? /^PrivateServe-Server-(\d+\.\d+\.\d+)-preview(\d*)-linux-amd64\.tar\.gz$/
    : new RegExp('^PrivateServe-' + edition + '-(\\d+\\.\\d+\\.\\d+)-preview(\\d+)-amd64\\.deb$')
  const candidates = []
  for (const release of rows) {
    if (release.draft || !/^[a-zA-Z0-9_.-]+$/.test(release.tag_name)) continue
    for (const file of release.assets || []) {
      const m = pattern.exec(file.name)
      if (!m || file.state !== 'uploaded' || !/^sha256:[a-f0-9]{64}$/.test(file.digest)) continue
      const url = host + 'download/' + release.tag_name + '/' + file.name
      if (file.browser_download_url !== url) continue
      candidates.push({ version: m[1], preview: Number(m[2] || 1), name: file.name, url, sha256: file.digest.slice(7) })
    }
  }
  const compare = (a, b) => a.version.localeCompare(b.version, 'en', { numeric: true }) || a.preview - b.preview
  const latest = candidates.sort(compare).at(-1)
  const current = { version, preview }
  return { current, update: latest && compare(latest, current) > 0 ? latest : null, published: Boolean(latest && compare(latest, current) >= 0) }
}
export async function checkRelease (edition) {
  const res = await fetch('https://api.github.com/repos/' + repo + '/releases?per_page=50', {
    headers: { 'User-Agent': 'PrivateServe-Linux/' + version }, redirect: 'error', signal: AbortSignal.timeout(12000)
  })
  if (!res.ok) throw Error('GitHub HTTP ' + res.status)
  return selectRelease(edition, await res.json())
}
