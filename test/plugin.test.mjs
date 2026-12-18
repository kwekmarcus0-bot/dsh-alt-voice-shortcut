import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import vm from 'node:vm'

// These are isolated unit/registration checks, NOT a browser or microphone test.
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const source = await readFile(join(root, 'client.js'), 'utf8')
const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const text = (tag, attrs = {}, children = [], isConnected = true) => {
  const node = {
    tagName: tag.toUpperCase(), attrs: new Map(Object.entries(attrs).map(([k, v]) => [k, String(v)])),
    children, disabled: false, isConnected, clicks: 0,
    getAttribute(k) { return this.attrs.get(k) ?? null },
    hasAttribute(k) { return this.attrs.has(k) },
    click() { this.clicks += 1; if (this.onClick) this.onClick() },
    querySelectorAll(selector) {
      const all = this.children.flatMap(child => [child, ...child.querySelectorAll('*')])
      if (selector === '*') return all
      if (selector === 'span') return all.filter(x => x.tagName === 'SPAN')
      if (selector === 'button') return all.filter(x => x.tagName === 'BUTTON')
      if (selector === '[role="dialog"][aria-modal="true"], [data-menu-popup], [role="menu"]') return []
      const attr = selector.match(/^\[(\w[\w-]*)\]$/)?.[1]
      if (attr) return all.filter(x => x.hasAttribute(attr))
      throw new Error('Unexpected selector ' + selector)
    },
  }
  return node
}
// A virtual root: querySelectorAll includes matching top-level children, never the root.
const document = (...children) => text('#document', {}, children)
const idle = ({ setup = false, disabled = false, popup, label = '开始录音' } = {}) => {
  const attrs = { type: 'button', class: 'fD5ZVa_trigger', 'aria-label': setup ? '打开语音输入引导' : label }
  if (setup) attrs['aria-haspopup'] = 'dialog'
  if (popup !== undefined) attrs['aria-haspopup'] = popup
  const button = text('button', attrs)
  button.disabled = disabled
  const anchor = text('span', { class: 'fD5ZVa_triggerAnchor' }, [button])
  return { doc: document(anchor), button }
}
const active = (phase, { disabled = false, buttons = 2 } = {}) => {
  const cancel = text('button', { type: 'button', class: 'fD5ZVa_roundButton', 'aria-label': '取消' })
  const stop = text('button', { type: 'button', class: 'fD5ZVa_roundButton', 'aria-label': '停止并识别' })
  stop.disabled = disabled
  const row = text('div', { class: 'fD5ZVa_captureRow', 'data-voice-activity': phase }, buttons === 2 ? [cancel, stop] : [cancel])
  return { doc: document(row), cancel, stop, row }
}
const boot = (overrides = {}) => {
  let registration
  const window = {
    __ModuleLoader__: { load(value) { registration = value } },
    setTimeout: (fn, ms) => { const timer = { fn, ms, cleared: false }; timers.push(timer); return timer },
    clearTimeout: (timer) => { timer.cleared = true },
    addEventListener(type, fn, capture) {
      const key = `${type}:${capture === true}`
      ;(listeners[key] ??= []).push(fn)
    },
    removeEventListener(type, fn, capture) {
      const key = `${type}:${capture === true}`
      listeners[key] = (listeners[key] ?? []).filter(item => item !== fn)
    },
  }
  const timers = []
  const listeners = {}
  vm.runInNewContext(source, { window, console })
  assert.equal(registration.id, '@local/dsh-voice-shortcut')
  let reactCalls = 0
  const plugin = registration.factory((id) => {
    assert.equal(id, 'react')
    return { createElement: (type, props, ...children) => ({ type, props, children }), useSyncExternalStore: (...args) => {
      reactCalls += 1; return args[1]()
    } }
  })
  const state = { locale: {}, disposed: 0, notice: null, overlay: null }
  let seq = 0
  const ctx = {
    locale: {
      register(namespace, dictionaries) { state.locale[namespace] = dictionaries },
      bind: (namespace) => (key) => state.locale[namespace].zh[key],
    },
    slots: {
      inject(name, fn) { assert.equal(name, 'shell.overlay'); state.overlay = fn() },
      register(info, component) {
        assert.equal(info.name, 'shell.overlay')
        assert.equal(typeof info.label(), 'string')
        const fn = overrides.componentWrapper ? overrides.componentWrapper(component) : component
        state.notice = fn
        return () => { state.disposed += 1 }
      },
    },
    effect(fn) { const cleanup = fn(); state.cleanup = cleanup; return cleanup },
  }
  if (overrides.ctx) overrides.ctx(ctx, state)
  plugin.apply(ctx)
  const key = (type, { code = 'AltLeft', key = 'Alt', altKey = true, ctrlKey = false, shiftKey = false, metaKey = false,
    repeat = false, defaultPrevented = false } = {}) => {
    const event = { type, code, key, altKey, ctrlKey, shiftKey, metaKey, repeat, defaultPrevented,
      prevented: false, preventDefault() { this.prevented = true } }
    for (const fn of listeners[`${type}:true`] ?? []) fn(event)
    return event
  }
  const tap = (options) => { key('keydown', options); return key('keyup', options) }
  const execute = (doc) => {
    window.document = doc
    let release
    assert.doesNotThrow(() => { release = tap() })
    assert.equal(release.prevented, true)
    return release
  }
  return {
    plugin, state, window, timers, listeners, execute, key, tap,
    blur: () => { for (const fn of listeners['blur:false'] ?? []) fn() },
    pointerdown: () => { for (const fn of listeners['pointerdown:true'] ?? []) fn({ type: 'pointerdown' }) },
    activate: (doc, options = {}) => { window.document = doc; key('keydown', options); return key('keyup', options) },
    render: () => state.notice ? state.notice() : null,
    get reactCalls() { return reactCalls },
  }
}

test('package has no runtime dependencies and references only shipped local files', async () => {
  assert.equal(manifest.name, '@local/dsh-voice-shortcut')
  assert.equal(manifest.version, '1.0.0')
  assert.equal(manifest.private, undefined)
  assert.equal(manifest.license, 'MIT')
  assert.deepEqual(manifest.engines, { dsh: '^0.3.0-rc.4' })
  assert.equal(manifest.repository.url, 'git+https://github.com/kwekmarcus0-bot/dsh-alt-voice-shortcut.git')
  assert.match(await readFile(join(root, 'LICENSE'), 'utf8'), /^MIT License\r?\n/)
  assert.equal(manifest.dependencies, undefined)
  assert.deepEqual(manifest.dsh, {
    bundle: { patch: './cordis.patch.yml' },
    client: { platform: 'web', immediately: true },
  })
  for (const relative of Object.values(manifest.exports).filter(value => typeof value === 'string')) {
    if (relative.includes('*')) continue
    await readFile(join(root, relative), 'utf8')
  }
  for (const relative of ['locale/zh.json', 'locale/en.json']) await readFile(join(root, relative), 'utf8')
  assert.equal(manifest.exports['./icon'], undefined, 'no unused artwork')
  // Git for Windows may normalize text files to CRLF on checkout.
  const patch = (await readFile(join(root, './cordis.patch.yml'), 'utf8')).replaceAll('\r\n', '\n')
  assert.equal(patch, "- insert:\n    - id: dsh-voice-shortcut\n      name: '@local/dsh-voice-shortcut'\n")
  for (const language of ['zh', 'en']) {
    const messages = JSON.parse(await readFile(join(root, `locale/${language}.json`), 'utf8'))
    assert.match(messages.meta.title, /快捷|shortcut/i)
    assert.match(messages.meta.description, /语音|Voice input/)
  }
  assert.deepEqual(await readdir(join(root, 'locale')), ['en.json', 'zh.json'])
  assert.equal(typeof (await import('../index.js')).apply, 'function')
})

test('factory exposes only a local client module without the native shortcut service', () => {
  const b = boot()
  assert.equal(b.plugin.name, 'dsh-voice-shortcut')
  assert.deepEqual(Array.from(b.plugin.inject), ['locale', 'slots'])
  assert.equal(typeof b.plugin.apply, 'function')
  assert.equal(typeof b.plugin.inspect, 'function')
  assert.equal(typeof b.plugin.activate, 'function')
})

test('registers no native binding, so the old combination is not occupied', () => {
  const b = boot()
  assert.equal(b.state.locale['dsh-voice-shortcut'].zh.command, '开始／停止语音输入（Alt）')
  assert.equal(b.state.locale['dsh-voice-shortcut'].en.command, 'Start / stop voice input (Alt)')
  assert.equal(b.state.disposed, 0)
  assert.deepEqual(Object.keys(b.listeners).sort(), ['blur:false', 'keydown:true', 'keyup:true', 'pointerdown:true'])
})

test('recognises the exact compiled trigger and active marker across locale labels', () => {
  const b = boot()
  for (const options of [{}, { label: 'Start recording' }]) {
    const idleView = idle(options)
    const result = b.plugin.inspect(idleView.doc)
    assert.equal(result.kind, 'start')
    assert.equal(result.button, idleView.button)
  }
  const setup = idle({ setup: true })
  const setupResult = b.plugin.inspect(setup.doc)
  assert.equal(setupResult.kind, 'setup')
  assert.equal(setupResult.button, setup.button)
  for (const phase of ['requesting', 'recording', 'transcribing', 'feedback']) {
    const view = active(phase)
    const inspected = b.plugin.inspect(view.doc)
    assert.equal(inspected.kind, phase === 'recording' ? 'stop' : phase)
    if (phase === 'recording') assert.equal(inspected.button, view.stop, 'never clicks Cancel')
  }
})

test('start, stop, progress no-op and feedback no-op send one ordinary click each', () => {
  const b = boot(Object.assign({}, {
    componentWrapper: component => component,
  }))
  const render = b.render
  const view = idle()
  b.execute(view.doc)
  assert.equal(view.button.clicks, 1)
  assert.equal(render(), null, 'official recording progress needs no duplicate notice')

  const recording = active('recording')
  b.execute(recording.doc)
  assert.equal(recording.stop.clicks, 1)
  assert.equal(recording.cancel.clicks, 0)
  assert.equal(render(), null)

  for (const phase of ['requesting', 'transcribing']) {
    const view = active(phase)
    b.execute(view.doc)
    assert.equal(view.cancel.clicks + view.stop.clicks, 0)
    assert.equal(render().props['data-notice-kind'], phase)
    assert.match(render().children[0], /请稍候/)
  }
  const failed = active('feedback')
  b.execute(failed.doc)
  assert.equal(failed.cancel.clicks + failed.stop.clicks, 0)
  assert.equal(b.render().props['data-notice-kind'], 'feedback')
})

test('a setup-required trigger uses the official guide instead of recording', () => {
  const b = boot()
  const view = idle({ setup: true })
  b.execute(view.doc)
  assert.equal(view.button.clicks, 1)
  assert.equal(b.render().props['data-notice-kind'], 'setup')
  assert.match(b.render().props.className, /dsh-voice-shortcut-notice/)
  assert.equal(b.render().props.role, 'status')
  assert.equal(b.render().props.style.pointerEvents, 'none')
})

test('missing, malformed, disabled, locked and duplicated controls never click', () => {
  const b = boot()
  for (const bad of [null, {}]) {
    assert.equal(b.plugin.inspect(bad).kind, 'unavailable')
    assert.equal(b.plugin.activate(bad).kind, 'unavailable')
  }
  const throwing = { querySelectorAll: () => { throw new Error('simulated detached document') } }
  assert.throws(() => b.plugin.inspect(throwing), /simulated detached document/)
  assert.equal(b.plugin.activate(throwing).kind, 'unavailable')
  b.window.document = throwing
  assert.doesNotThrow(() => b.tap())
  assert.equal(b.render(), null)
  // Each view must fail before its button.click() is reached.
  for (const bad of [
    idle({ disabled: true }),
    idle({ popup: 'menu', label: 'x' }),
    idle({ label: '' }),
  ]) {
    assert.equal(b.plugin.activate(bad.doc).kind, 'unavailable')
    assert.equal(bad.button.clicks, 0)
  }
  for (const phase of ['recordings', 'requiring', '', 'idle', 'stopping']) {
    const v = active(phase)
    assert.equal(b.plugin.activate(v.doc).kind, 'unavailable')
    assert.equal(v.stop.clicks + v.cancel.clicks, 0)
  }
  const locked = active('recording', { disabled: true })
  assert.equal(b.plugin.activate(locked.doc).kind, 'unavailable')
  assert.equal(locked.stop.clicks + locked.cancel.clicks, 0)
  const oneButton = active('recording', { buttons: 1 })
  assert.equal(b.plugin.activate(oneButton.doc).kind, 'unavailable')
  assert.equal(oneButton.cancel.clicks, 0)

  const a = idle(), c = idle()
  const two = document(a.doc.children[0], c.doc.children[0])
  assert.equal(b.plugin.activate(two).kind, 'unavailable')
  assert.equal(a.button.clicks + c.button.clicks, 0)

  // Marker duplicate even if an idle trigger is also still mounted.
  const one = active('recording'), other = active('recording')
  const ambiguous = document(one.doc.children[0], other.doc.children[0])
  assert.equal(b.plugin.activate(ambiguous).kind, 'unavailable')
  assert.equal(one.stop.clicks + other.stop.clicks, 0)

  const spoofed = { tagName: 'BUTTON', getAttribute: (k) => ({ type: 'button', 'aria-label': 'stop' }[k] ?? null), disabled: false, isConnected: true, click() { assert.fail('must click only the official marked button') } }
  one.row.children[1] = spoofed
  assert.equal(b.plugin.activate(one.doc).kind, 'unavailable')

  // A plain button with no marker cannot be clicked.
  const plain = text('button', { type: 'button', 'aria-label': 'Start recording', class: 'trigger' })
  assert.equal(b.plugin.activate(document(plain)).kind, 'unavailable')
  assert.equal(plain.clicks, 0)
})

test('a disconnected official node is not clicked', () => {
  const b = boot()
  const view = idle()
  view.button.isConnected = false
  assert.equal(b.plugin.activate(view.doc).kind, 'unavailable')
  assert.equal(view.button.clicks, 0)
  const stopView = active('recording')
  stopView.stop.isConnected = false
  assert.equal(b.plugin.activate(stopView.doc).kind, 'unavailable')
  assert.equal(stopView.stop.clicks + stopView.cancel.clicks, 0)
})

test('notice is concise, replaces its predecessor, and clears after its own timeout', () => {
  const b = boot()
  const render = b.render
  const start = b.timers.length
  b.execute(active('requesting').doc)
  assert.equal(b.timers.length, start + 1)
  const first = b.timers.at(-1)
  assert.equal(first.ms, 2600)
  assert.equal(first.cleared, false)
  assert.notEqual(render(), null)
  b.execute(active('transcribing').doc)
  assert.equal(first.cleared, true)
  const second = b.timers.at(-1)
  assert.equal(second.cleared, false)
  assert.equal(render().props['data-notice-kind'], 'transcribing')
  second.fn()
  assert.equal(render(), null)
})

test('sync click dispatch is reentrancy guarded and exceptions are contained', () => {
  const b = boot()
  const view = idle()
  b.window.document = view.doc
  view.button.onClick = () => { assert.doesNotThrow(() => { b.key('keyup') }) }
  b.key('keydown')
  assert.doesNotThrow(() => { b.key('keyup') })
  assert.equal(view.button.clicks, 1, 'a reentrant activation during click is ignored')
  const broken = idle()
  broken.button.click = () => { throw new Error('simulated page error') }
  b.execute(broken.doc)
  assert.equal(b.render().props['data-notice-kind'], 'unavailable')
})

test('slots read live store updates only while notice changes', () => {
  const b = boot()
  const initial = b.reactCalls
  assert.equal(b.render(), null)
  b.execute(active('requesting').doc)
  assert.equal(b.reactCalls, initial + 1)
  assert.equal(b.render().props['data-notice-kind'], 'requesting')
})

for (const side of ['AltLeft', 'AltRight']) {
  test(`${side}: release toggles start and stop; repeat does not toggle again`, () => {
    const b = boot()
    const view = idle()
    b.window.document = view.doc
    b.key('keydown', { code: side })
    assert.equal(view.button.clicks, 0, 'do not activate while Alt is still held')
    assert.equal(b.key('keydown', { code: side, repeat: true }).prevented, false)
    assert.equal(b.key('keyup', { code: side }).prevented, true)
    assert.equal(view.button.clicks, 1)
    assert.equal(b.key('keyup', { code: side }).prevented, false)
    assert.equal(view.button.clicks, 1, 'an unmatched keyup does nothing')
    const recording = active('recording')
    b.execute(recording.doc)
    assert.equal(recording.stop.clicks, 1)
    assert.equal(recording.cancel.clicks, 0)
  })
}

test('only the matching unmodified Alt completes the gesture', () => {
  const b = boot()
  const view = idle()
  b.window.document = view.doc
  for (const [side, other] of [['AltLeft', 'AltRight'], ['AltRight', 'AltLeft']]) {
    b.key('keydown', { code: side })
    b.key('keydown', { code: other })
    assert.equal(b.key('keyup', { code: other }).prevented, false)
    assert.equal(b.key('keyup', { code: side }).prevented, false)
  }
  for (const options of [
    { ctrlKey: true }, { shiftKey: true }, { metaKey: true },
    { key: 'AltGraph', ctrlKey: true }, { defaultPrevented: true },
  ]) {
    assert.equal(b.activate(view.doc, options).prevented, false, JSON.stringify(options))
  }
  // A key held before the listener was installed may not have seen its keydown.
  assert.equal(b.key('keyup', { code: 'AltLeft', repeat: true }).prevented, false)
  assert.equal(view.button.clicks, 0)
  for (const chord of ['KeyA', 'Tab', 'F4', 'AltGraph', 'ControlLeft']) {
    b.key('keydown', { code: 'AltLeft' })
    b.key('keydown', { code: chord, key: chord === 'AltGraph' ? 'AltGraph' : 'a', ctrlKey: chord === 'AltGraph' })
    b.key('keyup', { code: chord })
    b.key('keyup', { code: 'AltLeft' })
  }
  assert.equal(view.button.clicks, 0)
})

test('AltRight can arrive as a plain Alt or as the Windows AltGraph label', () => {
  for (const options of [
    { code: 'AltRight', key: 'Alt', altKey: true },
    { code: 'AltRight', key: 'AltGraph', altKey: true, ctrlKey: true },
  ]) {
    const b = boot()
    const view = idle()
    b.window.document = view.doc
    b.key('keydown', options)
    b.key('keyup', options)
    assert.equal(view.button.clicks, 1)
  }
})

test('blur, pointerdown, modal, menu and terminal cancel activation', () => {
  for (const interruption of ['blur', 'pointerdown', 'modal', 'menu', 'dialog', 'terminal']) {
    const b = boot()
    const view = idle()
    const terminal = { closest(selector) { return selector === '.xterm' ? {} : null } }
    view.doc.activeElement = interruption === 'terminal' ? terminal : null
    view.doc.querySelectorAll = (selector) => {
      assert.equal(selector, '[role="dialog"][aria-modal="true"], [data-menu-popup], [role="menu"]')
      return interruption === 'modal' || interruption === 'menu' || interruption === 'dialog' ? [{}] : []
    }
    b.window.document = view.doc
    b.key('keydown')
    if (interruption === 'blur') b.blur()
    if (interruption === 'pointerdown') b.pointerdown()
    if (interruption === 'modal' || interruption === 'menu' || interruption === 'dialog') view.doc.querySelectorAll = () => []
    assert.equal(b.key('keyup').prevented, false, interruption)
    assert.equal(view.button.clicks, 0, interruption)
  }
})

for (const tag of ['input', 'textarea', '[contenteditable="true"]']) {
  test(`${tag}: typing context allows a plain Alt tap`, () => {
    const b = boot()
    const view = idle()
    const editable = text(tag === 'input' ? 'input' : tag === 'textarea' ? 'textarea' : 'div')
    editable.closest = () => null
    view.doc.activeElement = editable
    b.window.document = view.doc
    assert.equal(b.tap().prevented, true)
    assert.equal(view.button.clicks, 1)
  })
}

test('teardown removes every listener and ignores late input', () => {
  const b = boot()
  const view = idle()
  b.window.document = view.doc
  b.state.cleanup()
  assert.ok(Object.values(b.listeners).every(group => group.length === 0))
  assert.equal(b.activate(view.doc).prevented, false)
  assert.equal(view.button.clicks, 0)
})
