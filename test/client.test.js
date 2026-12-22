import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import React from 'react'

function load(url) {
  let plugin
  const window = { __ModuleLoader__: { load({ factory }) {
    plugin = factory(name => name === 'react' ? React : { Button: 'button', Switch: 'input' })
  } } }
  const document = { createElement: () => ({ setAttribute() {}, remove() {} }), head: { appendChild() {} } }
  runInNewContext(readFileSync(new URL(url), 'utf8'), { window, document })
  return plugin
}

test('manager composer labels follow the current session and revert on unload', async () => {
  const manager = load(import.meta.resolve('@awoodwhale/dsh-skill-mcp-manager/client'))
  const bridge = load(new URL('../client.js', import.meta.url))
  const entries = []
  let locale = 'zh', tables, dispose
  const slots = {
    inject: (_, mount) => mount(),
    register: (options, component) => entries.push({ options, component }),
    entriesOfSlot: slot => entries.filter(e => e.options.name === slot),
    subscribe: () => () => {},
  }
  const ctx = {
    slots, effect: start => { dispose = start() },
    get: name => name === 'slots' ? slots : { snapshot: async () => ({}) },
    remote: { $mount() {}, $on() {} },
    locale: {
      bind: () => key => tables[locale][key],
      register: (_, values) => { tables = values },
      subscribe() {},
    },
  }
  await manager.apply(ctx)
  const Composer = slots.entriesOfSlot('conversation.input.left')[0].component
  const instance = new Composer({ sessionId: 'one' })
  const data = { sessionId: 'one', temp: { offSkills: ['test'] }, skills: [
    { name: 'test', source: 'dsh', off: true, effective: false },
  ] }
  Object.assign(instance.state, { open: true, loading: false, data, closed: { dsh: false } })
  const sheet = () => instance.render().props.children[1].props
  const original = sheet().subtitle
  bridge.apply(ctx)
  assert.equal(sheet().subtitle, original)
  data.ntrSessionChoices = true
  assert.match(sheet().subtitle, /后续回合/)
  assert.match(sheet().footer.props.children[0].props.children, /本对话/)
  data.sessionId = 'two'
  assert.equal(sheet().subtitle, original)
  data.sessionId = 'one'
  locale = 'en'
  assert.match(sheet().subtitle, /across turns/)
  dispose()
  assert.match(sheet().subtitle, /this message only/)
})
