window.__ModuleLoader__.load({
  id: 'dsh-ntr-skill-mcp-bridge',
  factory(require) {
    const React = require('react')
    const slot = 'conversation.input.left'

    // Keep the manager's controls, callbacks, and user-supplied names intact.
    function sessionLabels(node) {
      if (Array.isArray(node)) return node.map(sessionLabels)
      if (!React.isValidElement(node)) return node
      const { key, props } = node
      const changes = {}
      const scope = text => text.replace('这一次', '本对话').replace('this time', 'in this chat')
        .replace('this message', 'this chat')
      if (key === 'sheet') {
        const zh = props.title.includes('这一次')
        changes.title = zh ? '本对话的 Skill 和 MCP' : 'Skills and MCP for this chat'
        changes.subtitle = zh
          ? '开关只影响当前 NTR 对话，后续回合会保留你的选择。点击「全部恢复」可恢复默认设置。'
          : 'Changes stay in this NTR chat across turns. Choose Restore all to return to the defaults.'
        changes.footer = sessionLabels(props.footer)
      }
      if (key === 'chip' || key === 'all') changes.title = scope(props.title)
      if (key === 'sw' || key === 'all' || props.id === 'carry') changes.label = scope(props.label)
      if (typeof props.children === 'string') {
        if (key === 'x' || key === 'f' || key === 'd' || props.className === 'acap-sheet-count') {
          changes.children = scope(props.children)
        }
      } else if (props.children) changes.children = sessionLabels(props.children)
      return Object.keys(changes).length ? React.cloneElement(node, changes) : node
    }

    function apply(ctx) {
      ctx.effect(() => {
        const slots = ctx.get('slots')
        let current, restore
        function sync() {
          const entry = slots.entriesOfSlot(slot).find(e => e.options.id === 'skill-mcp-manager')
          const proto = entry?.component?.prototype
          if (proto === current) return
          restore?.()
          current = proto
          const original = proto?.renderChip
          if (typeof original !== 'function') return
          function renderChip() {
            const chip = original.call(this)
            const data = this.state.data
            if (!data?.ntrSessionChoices || data.sessionId !== this.sessionId) return chip
            return sessionLabels(chip)
          }
          proto.renderChip = renderChip
          restore = () => {
            if (proto.renderChip === renderChip) proto.renderChip = original
          }
        }
        sync()
        const unsubscribe = slots.subscribe(slot, sync)
        return () => { unsubscribe(); restore?.() }
      })
    }
    return { name: 'dsh-ntr-skill-mcp-bridge', inject: ['slots'], apply }
  },
})
