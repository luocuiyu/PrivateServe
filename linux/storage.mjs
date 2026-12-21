import fs from 'node:fs'
import path from 'node:path'
import { createCipheriv, createDecipheriv, randomBytes, randomUUID, createHash } from 'node:crypto'

export const inContainer = process.env.PS_CONTAINER === '1'
export const desktop = Boolean(process.send && process.env.PS_DESKTOP_HOME)
const root = desktop ? process.env.PS_DESKTOP_HOME : inContainer ? '' : '/var/lib/privateserve-server'
const data = root + '/data'
export const secrets = root + '/secrets'
process.env.HOME = data
for (const dir of [data, secrets]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 })

function secret (name) {
  const file = path.join(secrets, name)
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, randomBytes(32).toString('hex') + '\n', { mode: 0o600, flag: 'wx' })
  }
  const value = fs.readFileSync(file, 'utf8').trim()
  if (!/^[a-f0-9]{64}$/.test(value)) throw Error('Invalid secret file: ' + name)
  return value
}

const marker = path.join(data, '.vault-id')
if (!fs.existsSync(path.join(secrets, 'vault.key')) && fs.existsSync(marker)) {
  throw Error('Missing ' + secrets + '/vault.key. Restore the matching secrets directory.')
}
const key = Buffer.from(secret('vault.key'), 'hex')
const id = createHash('sha256').update(key).digest('hex')
if (!fs.existsSync(marker)) fs.writeFileSync(marker, id, { mode: 0o600, flag: 'wx' })
if (fs.readFileSync(marker, 'utf8') !== id) throw Error('Incompatible data and secrets volumes.')
export const adminPassword = secret('admin-password')

// Bind each account file to its location, including provider and region.
export function writePrivate (file, json) {
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  cipher.setAAD(Buffer.from(path.relative(data, file)))
  const bytes = Buffer.concat([nonce, cipher.update(json, 'utf8'), cipher.final(), cipher.getAuthTag()])
  const temp = file + '.' + randomUUID() + '.tmp'
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  try {
    fs.writeFileSync(temp, bytes, { mode: 0o600, flag: 'wx' })
    fs.renameSync(temp, file)
  } finally { fs.rmSync(temp, { force: true }) }
}

export function readPrivate (file) {
  const bytes = fs.readFileSync(file)
  const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
  decipher.setAAD(Buffer.from(path.relative(data, file)))
  decipher.setAuthTag(bytes.subarray(-16))
  return Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString('utf8')
}

export function createVault (dir) {
  const file = path.join(dir, 'accounts.enc')
  return {
    persistent: true,
    async load () { return fs.existsSync(file) ? JSON.parse(readPrivate(file)) : null },
    async save (session) { writePrivate(file, JSON.stringify(session)) },
    async clear () { fs.rmSync(file, { force: true }) }
  }
}
