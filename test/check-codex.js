// Optional local compatibility check: no login, thread or model request.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { codexLaunch } from '../native.js'

const cwd = mkdtempSync(join(tmpdir(), 'ntr-codex-check-'))
const folder = join(cwd, '.agents', 'skills', 'pasted-folder')
const path = join(folder, 'SKILL.md')

async function check(config) {
  const { SystemRoot, PATH, TEMP, TMP } = process.env
  const child = spawn('codex', ['app-server', '-c', `skills.config=${config}`], {
    cwd, windowsHide: true, timeout: 15000, stdio: ['pipe', 'pipe', 'ignore'],
    env: { SystemRoot, PATH, TEMP, TMP, USERPROFILE: cwd, LOCALAPPDATA: cwd, APPDATA: cwd },
  })
  const done = once(child, 'close')
  const send = msg => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n')
  send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'ntr-check', version: '1' } } })
  try {
    for await (const line of createInterface({ input: child.stdout })) {
      const response = JSON.parse(line)
      assert.ok(!response.error, 'Codex rejected the request')
      if (response.id === 1) {
        send({ method: 'initialized' })
        send({ id: 2, method: 'skills/list', params: { cwds: [cwd], forceReload: true } })
      }
      if (response.id === 2) {
        return response.result.data[0].skills.find(s => s.name === 'pasted-skill')?.enabled
      }
    }
    throw new Error('Codex did not return a skills list')
  } finally {
    child.kill()
    await done
  }
}

try {
  mkdirSync(folder, { recursive: true })
  copyFileSync(new URL('fixtures/SKILL.md', import.meta.url), path)
  const launch = codexLaunch({ env: { CODEX_CONFIG: '{}' } }, [{ path, name: 'pasted-skill' }])
  const [rule] = JSON.parse(launch.env.CODEX_CONFIG).skills.config
  assert.equal(await check('[]'), true, 'fixture must be visible without the override')
  assert.equal(await check(`[{path=${JSON.stringify(rule.path)},enabled=${rule.enabled}}]`), false)
  console.log('Codex skills/list: pasted-skill enabled → disabled')
} finally {
  rmSync(cwd, { recursive: true, force: true, maxRetries: 3 })
}
