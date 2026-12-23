window.__ModuleLoader__.load({
  id: 'dsh-ntr-skill-mcp-bridge',
  factory(require) {
    const React = require('react')
    const slot = 'conversation.input.left'

    // Reuse the manager's controls and RPC handlers. Only rewrite UI labels,
    // never skill names, descriptions or the other composer's locale table.
    function sessionLabels(node, zh, count) {
      if (Array.isArray(node)) return node.map(child => sessionLabels(child, zh, count))
      if (!React.isValidElement(node)) return node
      const { className, children, label, title, footer } = node.props
      const props = {}
      const summary = zh ? `当前会话已单独设置 ${count} 项` : `Conversation overrides: ${count}`
      if (node.key === 'sheet') {
        props.title = zh ? '当前会话的能力' : 'Abilities for this conversation'
        props.subtitle = zh
          ? '仅对当前会话生效，重启后保留，直到手动更改或全部恢复。支持的 CLI 会在下次发送时同步原生技能。'
          : 'Choices persist in this conversation across restarts until you change or reset them. Supported CLIs sync native skills on the next message.'
        props.footer = sessionLabels(footer, zh, count)
      } else if (node.props.id === 'carry') {
        props.label = zh ? '当前会话的能力' : 'Abilities for this conversation'
      } else if (className === 'acap-chip') {
        props.title = count ? summary : (zh ? '设置当前会话的技能与 MCP' : 'Manage skills and MCP for this conversation')
      } else if (className === 'acap-sheet-count') {
        props.children = count ? summary : (zh ? '当前会话使用默认设置' : 'Using default settings')
      } else if (className === 'acap-temp-group-hint' && node.key === 'd') {
        props.children = children.replace('这一次不带', '已关闭').replace('dropped this time', 'disabled')
      } else if (node.key === 'x' || node.key === 'f') {
        const enabled = node.key === 'f'
        props.children = zh ? (enabled ? '会话已开启' : '会话已关闭') : (enabled ? 'Enabled here' : 'Disabled here')
      } else if (node.key === 'sw' || node.key === 'all') {
        props.label = label.replace('这一次是否带上', '在当前会话中启用').replace('这一次全部带上', '在当前会话中全部启用')
          .replace(' this time', ' in this conversation')
        if (title) props.title = title.replace('这一次不带', '关闭').replace('这一次带上', '开启')
          .replace(' this time', ' in this conversation')
      }
      if (children && typeof children === 'object' && !('children' in props)) {
        props.children = sessionLabels(children, zh, count)
      }
      return React.cloneElement(node, props)
    }

    function apply(ctx) {
      const { slots, locale } = ctx
      ctx.effect(() => {
        let original, unregister, closed = false
        const owned = new WeakSet()
        function sync() {
          if (closed) return
          const entry = slots.entries(slot).find(row => row.options.id === 'skill-mcp-manager'
            && !owned.has(row.component) && row.component?.prototype?.renderChip)
          if (entry === original) return
          original = entry
          unregister?.()
          unregister = undefined
          if (!entry) return
          class ConversationAbilities extends entry.component {
            renderChip() {
              const chip = super.renderChip()
              const data = this.state.data
              if (!data?.ntrSessionChoices || data.sessionId !== this.sessionId) return chip
              const zh = locale.resolveText({ zh: 'zh', en: 'en' }) === 'zh'
              return sessionLabels(chip, zh, this.changed())
            }
          }
          owned.add(ConversationAbilities)
          unregister = slots.inject(slot, () => slots.register({
            ...entry.options, name: slot, inject: entry.inject,
            label: () => locale.resolveText({ zh: '能力', en: 'Abilities' }),
            priority: (entry.options.priority ?? 0) - 1,
          }, ConversationAbilities))
        }
        // Registering a shadow entry also notifies subscribers synchronously.
        const unsubscribe = slots.subscribe(slot, () => queueMicrotask(sync))
        sync()
        return () => {
          closed = true
          unsubscribe()
          unregister?.()
        }
      })
    }
    return { name: 'dsh-ntr-skill-mcp-bridge', inject: ['slots', 'locale'], apply }
  },
})
