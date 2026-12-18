/*
 * Local DSH client plugin. Self-contained browser script; no build step and no
 * access to the official voice package's modules, audio, clipboard, or drafts.
 * The adapter talks only to the official buttons' rendered DOM.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-voice-shortcut',
  factory(require) {
    'use strict'
    const React = require('react')
    const NS = 'dsh-voice-shortcut'
    const NOTICE_ID = 'dsh-voice-shortcut.notice'
    const HOLD_MS = 2600
    const ALT_CODES = new Set(['AltLeft', 'AltRight'])
    const MODAL_SELECTOR = '[role="dialog"][aria-modal="true"], [data-menu-popup], [role="menu"]'

    const zh = {
      command: '开始／停止语音输入（Alt）',
      setup: '官方语音尚未就绪，已打开设置引导',
      requesting: '正在启动语音输入，请稍候',
      transcribing: '正在识别，请稍候',
      feedback: '请先处理官方语音提示，再使用快捷键',
      unavailable: '未找到可用的官方语音按钮，请确认「语音输入」实验功能已启用',
    }
    const en = {
      command: 'Start / stop voice input (Alt)',
      setup: 'Official voice is not ready yet; opened its setup guide',
      requesting: 'Starting voice input, please wait',
      transcribing: 'Transcribing, please wait',
      feedback: 'Resolve the official voice prompt before using the shortcut',
      unavailable: 'No enabled official voice button found; check that experimental Voice input is enabled',
    }

    const classes = (node) => (node.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean)
    const hasClass = (node, name) => classes(node).some((token) => token === name || token.endsWith('_' + name))
    const disconnected = (node) => node.isConnected === false
    const disabled = (node) => node.disabled === true || node.hasAttribute('disabled') || node.getAttribute('aria-disabled') === 'true'
    const typeButton = (node) => node.tagName.toUpperCase() === 'BUTTON' && node.getAttribute('type') === 'button'

    /**
     * Read only the rc.4 rendered voice-control state. This is deliberately an
     * internal-DOM adapter, not a supported official voice-control API.
     */
    function inspect(doc) {
      if (!doc || typeof doc.querySelectorAll !== 'function') return { kind: 'unavailable' }
      const roots = Array.from(doc.querySelectorAll('[data-voice-activity]'))
      if (roots.length > 1) return { kind: 'unavailable' }
      if (roots.length === 1) {
        const root = roots[0]
        const phase = root.getAttribute('data-voice-activity')
        if (phase === 'requesting' || phase === 'transcribing' || phase === 'feedback') return { kind: phase }
        if (phase !== 'recording' || disconnected(root)) return { kind: 'unavailable' }
        const buttons = Array.from(root.querySelectorAll('button'))
        const stop = buttons[buttons.length - 1]
        // Only the second official capture button in the recording phase is Stop.
        if (buttons.length !== 2 || !typeButton(stop) || !hasClass(stop, 'roundButton')
          || disabled(stop) || disconnected(stop) || !stop.getAttribute('aria-label')) return { kind: 'unavailable' }
        return { kind: 'stop', button: stop }
      }
      const anchors = Array.from(doc.querySelectorAll('span')).filter((node) => hasClass(node, 'triggerAnchor'))
      if (anchors.length !== 1 || disconnected(anchors[0])) return { kind: 'unavailable' }
      const anchor = anchors[0]
      const buttons = Array.from(anchor.querySelectorAll('button'))
      if (buttons.length !== 1) return { kind: 'unavailable' }
      const trigger = buttons[0]
      if (!typeButton(trigger) || !hasClass(trigger, 'trigger') || disabled(trigger)
        || disconnected(trigger) || !trigger.getAttribute('aria-label')) return { kind: 'unavailable' }
      const popup = trigger.getAttribute('aria-haspopup')
      if (popup === 'dialog') return { kind: 'setup', button: trigger }
      if (popup !== null) return { kind: 'unavailable' }
      return { kind: 'start', button: trigger }
    }

    /** A normal click on the visible official control; never retries or inserts. */
    function activate(doc) {
      let intent
      try { intent = inspect(doc) } catch { return { kind: 'unavailable' } }
      if (!intent.button) return intent
      try { intent.button.click() } catch { return { kind: 'unavailable' } }
      return { kind: intent.kind }
    }

    /** The same foreground boundaries as the desktop shortcut service. */
    function canTrigger(doc) {
      try {
        if (doc.querySelectorAll(MODAL_SELECTOR).length > 0) return false
        let active = doc.activeElement
        while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement
        return active?.closest?.('.xterm') == null
      } catch { return false }
    }

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-voice-shortcut: dictionaries')
      const t = ctx.locale.bind(NS)

      let current = null
      let timer
      let serial = 0
      const listeners = new Set()
      const snapshot = () => current
      const subscribe = (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      }
      const publish = () => { for (const listener of listeners) listener() }
      const clearNotice = () => {
        if (timer !== undefined) window.clearTimeout(timer)
        timer = undefined
        if (current !== null) { current = null; publish() }
      }
      const notice = (key) => {
        if (timer !== undefined) window.clearTimeout(timer)
        serial += 1
        const id = serial
        current = { id, kind: key, text: t(key) }
        publish()
        timer = window.setTimeout(() => {
          if (current?.id !== id) return
          timer = undefined
          current = null
          publish()
        }, HOLD_MS)
      }

      function ShortcutNotice() {
        const value = React.useSyncExternalStore(subscribe, snapshot, snapshot)
        if (value === null) return null
        return React.createElement('div', {
          className: 'dsh-voice-shortcut-notice',
          role: 'status',
          'aria-live': 'polite',
          'aria-atomic': 'true',
          'data-notice-kind': value.kind,
          style: {
            position: 'fixed',
            top: 'calc(var(--dsh-frame-overlay-top, 40px) + 8px)',
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 1100,
            pointerEvents: 'none',
            width: 'max-content',
            maxWidth: 'min(520px, calc(100vw - 48px))',
            padding: '10px 16px',
            borderRadius: 'var(--dsw-radius-lg)',
            background: 'var(--dsw-alias-toast-bg)',
            color: 'var(--dsw-alias-toast-label)',
            boxShadow: 'var(--dsw-shadow-lv3)',
            fontSize: 14,
            lineHeight: '22px',
            textAlign: 'center',
          },
        }, value.text)
      }

      // Only a brief, non-interactive notice for setup and cases where a single
      // press cannot start or stop. Official controls already show their progress.
      ctx.slots.inject('shell.overlay', () => ctx.slots.register({
        name: 'shell.overlay', id: NOTICE_ID, label: () => t('command'),
      }, ShortcutNotice))

      let active = false
      function run() {
        if (active) return
        active = true
        try {
          const outcome = activate(window.document)
          if (outcome.kind === 'setup') notice('setup')
          else if (outcome.kind === 'requesting' || outcome.kind === 'transcribing' || outcome.kind === 'feedback') notice(outcome.kind)
          else if (outcome.kind === 'unavailable') notice('unavailable')
        } finally { active = false }
      }

      ctx.effect(() => {
        // DSH's native shortcut bridge drops modifier-only presses and cannot
        // name AltLeft/AltRight. Listen only to this window and act on release,
        // so Alt+Tab, AltGr and every other chord can be cancelled first.
        const held = new Set()
        let candidate = null
        const reset = () => { held.clear(); candidate = null }
        const plainAlt = (event) => ALT_CODES.has(event.code) && !event.shiftKey && !event.metaKey
          && !event.repeat && !event.defaultPrevented
          && (event.key === 'Alt' ? !event.ctrlKey
            : event.code === 'AltRight' && event.key === 'AltGraph' && event.ctrlKey)
        const keydown = (event) => {
          if (!ALT_CODES.has(event.code)) { candidate = null; return }
          if (held.has(event.code)) return
          held.add(event.code)
          if (candidate !== null || held.size !== 1 || !plainAlt(event) || !canTrigger(window.document)) {
            candidate = null
            return
          }
          candidate = event.code
        }
        const keyup = (event) => {
          if (!ALT_CODES.has(event.code)) { candidate = null; return }
          held.delete(event.code)
          const eligible = candidate === event.code && held.size === 0 && plainAlt(event)
            && canTrigger(window.document)
          candidate = null
          if (!eligible) return
          event.preventDefault()
          run()
        }
        window.addEventListener('keydown', keydown, true)
        window.addEventListener('keyup', keyup, true)
        window.addEventListener('blur', reset)
        window.addEventListener('pointerdown', reset, true)
        return () => {
          window.removeEventListener('keydown', keydown, true)
          window.removeEventListener('keyup', keyup, true)
          window.removeEventListener('blur', reset)
          window.removeEventListener('pointerdown', reset, true)
          reset()
          clearNotice()
          listeners.clear()
        }
      }, 'dsh-voice-shortcut: Alt key and notice')
    }

    return { name: NS, inject: ['locale', 'slots'], apply, inspect, activate }
  },
})
