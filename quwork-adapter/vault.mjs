import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'

// Both Electron's child gateway and standalone Node can use Windows DPAPI.
// Send data over stdin only. Neither arguments nor logs contain account data.
function transform (input, decrypt) {
  const operation = decrypt ? 'Unprotect' : 'Protect'
  const script = [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.Security',
    '$bytes = [Convert]::FromBase64String([Console]::ReadLine())',
    '$result = [Security.Cryptography.ProtectedData]::' + operation + '($bytes, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '[Console]::Write([Convert]::ToBase64String($result))'
  ].join('; ')
  return new Promise((resolve, reject) => {
    const exe = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const fail = () => reject(new Error('Windows 无法处理 QuWork 加密凭据，请检查当前用户权限或移除后重新连接。'))
    const child = execFile(exe, ['-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, timeout: 12000 }, (error, stdout) => {
        if (error || !stdout.trim()) return fail()
        resolve(Buffer.from(stdout.trim(), 'base64'))
      })
    child.stdin.on('error', fail)
    child.stdin.end(input.toString('base64') + '\n')
  })
}

export function createVault (dir) {
  const file = path.join(dir, 'quwork.dpapi')
  const persistent = process.platform === 'win32'
  return {
    persistent,
    async load () {
      if (!persistent) return null
      const bytes = await fs.readFile(file).catch(error => {
        if (error.code !== 'ENOENT') throw error
      })
      if (!bytes) return null
      return JSON.parse((await transform(bytes, true)).toString())
    },
    async save (session) {
      if (!persistent) return
      const bytes = await transform(Buffer.from(JSON.stringify(session)), false)
      await fs.mkdir(dir, { recursive: true })
      const temp = file + '.' + randomUUID()
      try {
        await fs.writeFile(temp, bytes, { flag: 'wx', mode: 0o600 })
        await fs.rename(temp, file)
      } finally { await fs.rm(temp, { force: true }) }
    },
    async clear () {
      if (persistent) await fs.rm(file, { force: true })
    }
  }
}
