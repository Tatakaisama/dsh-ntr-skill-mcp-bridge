import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import Tools from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import * as plugin from '../index.js'

test('reload restores saved NTR choices before the first turn, including a late agent', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-reload-'))
  process.env.DSH_HOME = join(dir, '.dsh')
  process.env.USERPROFILE = dir
  assert.equal(homedir(), dir)
  const { attachComposerOverrides } = await import('../composer-overrides.js')
  const { store } = await plugin.loadPeers()
  const manager = await import('@awoodwhale/dsh-skill-mcp-manager')
  const storePath = join(dir, 'choices.json')
  const agent = { session: { header: { id: 'later', cwd: dir } } }
  const off = { offSkills: ['demo'], onSkills: ['keep'], offServers: ['server'], onServers: [] }
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }))
  for (const phase of ['save', 'reload', 'reset']) {
    const ctx = new Context()
    const live = []
    try {
      ctx.provide('agents', { list: () => live })
      ctx.provide('skills', { registerProvider() {} })
      ctx.provide('systemPrompt', { tools() {}, section() {}, getSectionOrder() { return 1 } })
      await ctx.plugin(Tools).await()
      ctx.get('tools').setRoot(new NativeToolRegistry())
      await ctx.plugin(manager, { mount: false, storePath }).await()
      const m = ctx.get('skillMcpManager')
      const composer = attachComposerOverrides(ctx, m, id => live.some(a => a.session.header.id === id), store)
      live.push(agent)
      const target = { sessionId: 'later' }
      if (phase === 'save') assert.equal((await m.setTemp({ ...target, ...off })).error, undefined)
      for (let turn = 0; turn < 2; turn++) {
        await ctx.serial(agent, 'agent/turn-stopping', { agent })
        const state = await m.composerState(target)
        assert.equal(state.ntrSessionChoices, true)
        assert.deepEqual(state.temp, phase === 'reset' ? store.normalizeTemp({}) : off)
      }
      if (phase === 'reload') await m.setTemp(target)
      composer.detach()
    } finally {
      await ctx.fiber.dispose()
    }
  }
})
