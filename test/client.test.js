import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import React from 'react'

const require = createRequire(import.meta.url)
const slot = 'conversation.input.left'

function load(file) {
  let plugin
  const window = { __ModuleLoader__: { load({ factory }) {
    plugin = factory(id => id === 'react' ? React : { Button: 'button', Switch: 'input' })
  } } }
  const document = { createElement: () => ({ setAttribute() {}, remove() {} }), head: { appendChild() {} } }
  runInNewContext(readFileSync(file, 'utf8'), { window, document, queueMicrotask, console })
  return plugin
}

test('real manager composer keeps ordinary labels and uses session labels in ACP only', async () => {
  const entries = []
  const listeners = new Set()
  const cleanups = []
  const slots = {
    entries: () => entries,
    subscribe(name, cb) { listeners.add(cb); return () => listeners.delete(cb) },
    inject(name, fn) { if (name === slot) return fn() },
    register(options, component) {
      const entry = { options, component, inject: options.inject }
      entries.push(entry)
      for (const notify of listeners) notify()
      return () => entries.splice(entries.indexOf(entry), 1)
    },
  }
  let lang = 'zh', tables
  const ctx = {
    slots, effect(fn) { cleanups.push(fn()) },
    get: () => ({ snapshot: async () => ({}) }),
    remote: { $mount() {}, $on() {} },
    locale: {
      resolveText: row => row[lang],
      register(ns, values) { tables = values },
      subscribe() {},
      bind: () => (key, args) => tables[lang][key].replace(/\{(\w+)\}/g, (_, param) => args[param]),
    },
  }
  const bridge = load(new URL('../client.js', import.meta.url))
  bridge.apply(ctx)
  await load(require.resolve('@awoodwhale/dsh-skill-mcp-manager/client')).apply(ctx)
  await Promise.resolve()
  assert.equal(entries.length, 2)
  const entry = entries.find(row => row.options.priority === -1)
  const panel = new entry.component(entry.inject('a'))
  const data = { sessionId: 'a', temp: { offSkills: ['demo'] },
    skills: [{ name: 'demo', scope: 'project', source: 'agents', off: true, effective: false }] }
  panel.state = { ...panel.state, data, open: true, closed: { agents: false }, loading: false }
  const render = () => panel.render().props.children[1].props
  assert.match(render().subtitle, /只对这一次/)
  data.ntrSessionChoices = true
  assert.match(render().subtitle, /重启后保留/)
  assert.doesNotMatch(JSON.stringify(render()), /这一次/)
  lang = 'en'
  assert.match(render().subtitle, /across restarts/)
  assert.doesNotMatch(JSON.stringify(render()), /this time|this message/)
  for (const dispose of cleanups.reverse()) dispose?.()
  assert.equal(entries.length, 1)
})
