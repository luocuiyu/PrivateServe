// One interactive sign-in per worker. No HTTP endpoint for passwords or SMS codes.
import { parentPort } from 'node:worker_threads'
import { KroworkAuthPlugin } from '../node_modules/magpie-krowork/index.mjs'

const request = globalThis.fetch
globalThis.fetch = (url, options = {}) => {
  const target = new URL(url)
  if (target.origin !== 'https://auth.krowork.com' || target.username || target.password) {
    throw Error('Unexpected sign-in origin')
  }
  return request(target, { ...options, redirect: 'manual', signal: AbortSignal.timeout(15000) })
}

const { auth } = await KroworkAuthPlugin({}, { region: 'cn' })
let confirm
parentPort.on('message', async input => {
  try {
    let result
    if (input.action === 'refresh') {
      result = await auth.refresh({ type: 'oauth', refresh: input.refresh })
    } else if (input.action === 'verify') {
      result = await confirm(input.code)
    } else {
      const sms = input.action === 'sms'
      const method = auth.methods.find(m => m.prompts.some(p => p.key === (sms ? 'phone' : 'email')))
      const step = await method.authorize(sms ? { phone: input.phone } : { email: input.email, password: input.password })
      if (sms) {
        confirm = step.callback
        parentPort.postMessage({ sent: true })
        return
      }
      result = await step.callback()
    }
    if (!result?.access || result.type === 'failed') throw Error('Sign-in failed')
    parentPort.postMessage({ access: result.access, refresh: result.refresh })
  } catch (error) {
    // Plugin exceptions can include arbitrary upstream text. Never send them to the renderer.
    parentPort.postMessage({ failed: true, expired: error.signIn === 'expired' })
  }
})
