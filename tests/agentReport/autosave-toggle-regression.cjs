'use strict'
// 复审 P3 回归：表格页「自动保存」开关（默认开启）。
// 契约：
// - agent-autosave-preference.js 纯模块：缺省/异常 → 开启；关闭后 shouldBlockForUnsaved 才阻止；
// - index.vue：关闭后 autosave 不排 timer/不保存；手动“保存”不受影响；
//   切换工作簿、打开版本管理、预览历史版本在“关闭+未保存”时提示并阻止；beforeunload 原生确认。
// 真实组件 data()/methods + 真实纯模块；vm 沙箱，无浏览器/无后端/无网络。
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const assert = require('assert')

const root = path.resolve(__dirname, '../..')
const babel = require(path.join(root, 'node_modules/@babel/core'))
const plugin = require(path.join(root, 'node_modules/@babel/plugin-transform-modules-commonjs'))
const prefFile = path.join(root, 'src/views/application/agentReport/agent-autosave-preference.js')
const vueFile = path.join(root, 'src/views/application/agentReport/index.vue')

let passed = 0
let failures = 0
async function test(name, fn) {
  try {
    await fn()
    passed++
    console.log('PASS ' + name)
  } catch (e) {
    failures++
    console.error('FAIL ' + name + ': ' + (e && e.stack ? e.stack : e))
  }
}

// 纯模块装载（agent-autosave-preference.js）
function loadModule(file) {
  const source = fs.readFileSync(file, 'utf8')
  const code = babel.transformSync(source, { configFile: false, babelrc: false, plugins: [plugin] }).code
  const moduleObject = { exports: {} }
  vm.runInNewContext(code, { module: moduleObject, exports: moduleObject.exports, console }, { filename: file })
  return moduleObject.exports
}
const pref = loadModule(prefFile)

// 与 c4-autosave-timing-regression.cjs 同源的相对依赖装载（缓存；index.vue 每次重新求值）
const plainCache = new Map()
function loadPlain(file) {
  if (plainCache.has(file)) return plainCache.get(file)
  const source = fs.readFileSync(file, 'utf8')
  const code = babel.transformSync(source, { configFile: false, babelrc: false, plugins: [plugin] }).code
  const moduleObject = { exports: {} }
  vm.runInNewContext(code, {
    module: moduleObject,
    exports: moduleObject.exports,
    console,
    performance,
    Blob,
    setTimeout: () => 0,
    clearTimeout() {},
    setInterval: () => 0,
    clearInterval() {},
    require(name) {
      if (name.startsWith('.')) {
        const target = path.resolve(path.dirname(file), name + (path.extname(name) ? '' : '.js'))
        if (target.endsWith('.vue')) return {}
        return loadPlain(target)
      }
      return {}
    }
  }, { filename: file })
  plainCache.set(file, moduleObject.exports)
  return moduleObject.exports
}

// 可记录 setTimeout / 可注入 window.localStorage 的组件沙箱
function loadIndex(options) {
  const opts = options || {}
  let source = fs.readFileSync(vueFile, 'utf8')
  source = source.match(/<script>([\s\S]*?)<\/script>/)[1]
  const moduleObject = { exports: {} }
  const timers = []
  const cleared = []
  const sandbox = {
    module: moduleObject,
    exports: moduleObject.exports,
    console,
    performance,
    Blob,
    sessionStorage: { setItem() {}, getItem() { return null }, removeItem() {}, key() { return null }, length: 0 },
    setTimeout: (fn, delay) => { const id = timers.length + 1; timers.push({ id, fn, delay }); return id },
    clearTimeout: id => { cleared.push(id) },
    setInterval: () => 0,
    clearInterval: () => {},
    require(name) {
      if (name === '@/api/ai/agent' || name === '@/api/ai/workbook' || name === '@/api/ai/import') {
        return new Proxy({}, { get: () => () => Promise.resolve({ code: 200, data: {} }) })
      }
      if (name.startsWith('.')) {
        const target = path.resolve(path.dirname(vueFile), name + (path.extname(name) ? '' : '.js'))
        if (target.endsWith('.vue')) return {}
        return loadPlain(target)
      }
      return {}
    }
  }
  if (opts.storage) {
    sandbox.window = {
      localStorage: opts.storage,
      addEventListener() {},
      removeEventListener() {}
    }
  }
  vm.runInNewContext(babel.transformSync(source, { configFile: false, babelrc: false, plugins: [plugin] }).code, sandbox, { filename: vueFile })
  return { component: moduleObject.exports.default, timers, cleared }
}

function fakeStorage(initial) {
  const map = Object.assign({}, initial || {})
  return {
    getItem(key) {
      return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : null
    },
    setItem(key, value) { map[key] = String(value) },
    removeItem(key) { delete map[key] }
  }
}

function page(options) {
  const loaded = loadIndex(options)
  const p = loaded.component.data()
  for (const [name, fn] of Object.entries(loaded.component.methods)) p[name] = fn.bind(p)
  p.$modal = {
    warnings: [],
    errors: [],
    successes: [],
    msgWarning(message) { this.warnings.push(String(message)) },
    msgError(message) { this.errors.push(String(message)) },
    msgSuccess(message) { this.successes.push(String(message)) }
  }
  return { p, timers: loaded.timers, cleared: loaded.cleared, component: loaded.component }
}

;(async () => {
  // ---------------- A. 纯模块：默认开启 / 读写 / 阻止判定 ----------------
  await test('storage key and block message are fixed', () => {
    assert.equal(pref.AUTO_SAVE_STORAGE_KEY, 'agentReport:autoSave')
    assert.equal(pref.UNSAVED_BLOCK_MESSAGE, '自动保存已关闭，当前有未保存修改；请先点击“保存”后再切换或预览历史版本。')
  })

  await test('readAutoSaveEnabled defaults to false for missing / throwing / invalid storage', () => {
    assert.equal(pref.readAutoSaveEnabled(null), false)
    assert.equal(pref.readAutoSaveEnabled(undefined), false)
    assert.equal(pref.readAutoSaveEnabled({}), false)
    assert.equal(pref.readAutoSaveEnabled({ getItem() { throw new Error('denied') } }), false)
    assert.equal(pref.readAutoSaveEnabled(fakeStorage({})), false)
    assert.equal(pref.readAutoSaveEnabled(fakeStorage({ [pref.AUTO_SAVE_STORAGE_KEY]: 'not-a-boolean' })), false)
    assert.equal(pref.readAutoSaveEnabled(fakeStorage({ [pref.AUTO_SAVE_STORAGE_KEY]: 'false' })), false)
    assert.equal(pref.readAutoSaveEnabled(fakeStorage({ [pref.AUTO_SAVE_STORAGE_KEY]: '0' })), false)
  })

  await test('readAutoSaveEnabled enables only for an explicit true / 1', () => {
    assert.equal(pref.readAutoSaveEnabled(fakeStorage({ [pref.AUTO_SAVE_STORAGE_KEY]: 'true' })), true)
    assert.equal(pref.readAutoSaveEnabled(fakeStorage({ [pref.AUTO_SAVE_STORAGE_KEY]: 'TRUE' })), true)
    assert.equal(pref.readAutoSaveEnabled(fakeStorage({ [pref.AUTO_SAVE_STORAGE_KEY]: ' 1 ' })), true)
  })

  await test('write false then read false; write true then read true', () => {
    const storage = fakeStorage({})
    assert.equal(pref.readAutoSaveEnabled(storage), false, 'missing key defaults to disabled')
    assert.equal(pref.writeAutoSaveEnabled(storage, false), true)
    assert.equal(storage.getItem('agentReport:autoSave'), 'false')
    assert.equal(pref.readAutoSaveEnabled(storage), false)
    assert.equal(pref.writeAutoSaveEnabled(storage, true), true)
    assert.equal(storage.getItem('agentReport:autoSave'), 'true')
    assert.equal(pref.readAutoSaveEnabled(storage), true)
    assert.equal(pref.writeAutoSaveEnabled(null, false), false, 'unavailable storage degrades silently')
  })

  await test('shouldBlockForUnsaved covers all four combinations', () => {
    assert.equal(pref.shouldBlockForUnsaved({ autoSaveEnabled: true, pendingCount: 0 }), false)
    assert.equal(pref.shouldBlockForUnsaved({ autoSaveEnabled: true, pendingCount: 3 }), false)
    assert.equal(pref.shouldBlockForUnsaved({ autoSaveEnabled: false, pendingCount: 0 }), false)
    assert.equal(pref.shouldBlockForUnsaved({ autoSaveEnabled: false, pendingCount: 3 }), true)
    assert.equal(pref.shouldBlockForUnsaved(undefined), false)
    assert.equal(pref.shouldBlockForUnsaved({ autoSaveEnabled: false, pendingCount: 'NaN' }), false)
  })

  // ---------------- B. 组件初始化：读取偏好，默认关闭 ----------------
  await test('component data defaults to disabled without storage or when storage throws', () => {
    assert.equal(page().p.autoSaveEnabled, false, 'no window/localStorage sandbox must be disabled')
    assert.equal(page({ storage: fakeStorage({}) }).p.autoSaveEnabled, false, 'missing key must be disabled')
    assert.equal(page({ storage: { getItem() { throw new Error('denied') }, setItem() {} } }).p.autoSaveEnabled, false)
  })

  await test('component data honors a persisted preference (false by default, true only when explicit)', () => {
    const disabled = fakeStorage({ [pref.AUTO_SAVE_STORAGE_KEY]: 'false' })
    assert.equal(page({ storage: disabled }).p.autoSaveEnabled, false)
    const enabled = fakeStorage({ [pref.AUTO_SAVE_STORAGE_KEY]: 'true' })
    assert.equal(page({ storage: enabled }).p.autoSaveEnabled, true, 'explicit true must enable the switch')
  })

  await test('toggle writes the preference, warns only when dirty and never saves', () => {
    const storage = fakeStorage({})
    const ctx = page({ storage })
    const p = ctx.p
    p.pendingChanges = [{ changeId: 'local-1' }]
    p.onAutoSaveChange(false)
    assert.equal(p.autoSaveEnabled, false)
    assert.equal(storage.getItem('agentReport:autoSave'), 'false')
    assert.equal(p.$modal.warnings.length, 1)
    assert.ok(p.$modal.warnings[0].indexOf('已关闭自动保存') >= 0)
    p.onAutoSaveChange(true)
    assert.equal(p.autoSaveEnabled, true)
    assert.equal(storage.getItem('agentReport:autoSave'), 'true')
    const clean = page({ storage: fakeStorage({}) })
    clean.p.pendingChanges = []
    clean.p.onAutoSaveChange(false)
    assert.equal(clean.p.$modal.warnings.length, 0, 'clean state must not nag')
  })

  // ---------------- C. 默认关闭：autosave 不触发；显式开启后行为不变 ----------------
  await test('default-off (no preference) schedules no timer and never saves', async () => {
    const { p, timers } = page()
    assert.equal(p.autoSaveEnabled, false, 'no preference means the switch is off')
    p.currentDocumentId = 1
    p.currentBranchId = 2
    p.pendingChanges = [{ changeId: 'local-1' }]
    p.largeDataMode = true
    const calls = []
    p.performAutosaveWorkingState = strict => { calls.push(strict); return Promise.resolve() }
    await p.autosaveWorkingState(false)
    await p.autosaveWorkingState(true)
    assert.equal(timers.length, 0, 'default-off must not schedule the large-data timer')
    assert.equal(calls.length, 0, 'default-off must not save even with pending changes')
  })

  await test('disabled autosave schedules no timer and never calls performAutosaveWorkingState', async () => {
    const { p, timers } = page()
    p.autoSaveEnabled = false
    p.currentDocumentId = 1
    p.currentBranchId = 2
    p.pendingChanges = [{ changeId: 'local-1' }]
    p.largeDataMode = true
    const calls = []
    p.performAutosaveWorkingState = strict => { calls.push(strict); return Promise.resolve() }
    await p.autosaveWorkingState(false)
    assert.equal(timers.length, 0, 'disabled must not schedule the large-data timer')
    assert.equal(calls.length, 0, 'disabled must not save (non-strict)')
    await p.autosaveWorkingState(true)
    assert.equal(calls.length, 0, 'disabled must not save even for strict callers')
    assert.equal(timers.length, 0)
  })

  await test('enabled autosave keeps the existing timer / strict behavior', async () => {
    const { p, timers } = page()
    p.autoSaveEnabled = true // 2026-12-11 默认关闭：本用例显式开启，验证既有自动保存时序不变
    p.currentDocumentId = 1
    p.currentBranchId = 2
    p.pendingChanges = [{ changeId: 'local-1' }]
    p.largeDataMode = true
    const calls = []
    p.performAutosaveWorkingState = strict => { calls.push(strict); return Promise.resolve() }
    await p.autosaveWorkingState(false)
    assert.equal(timers.length, 1, 'enabled large-data mode still schedules exactly one timer')
    assert.equal(timers[0].delay, 60000)
    timers[0].fn()
    assert.deepEqual(calls, [false])
    await p.autosaveWorkingState(true)
    assert.deepEqual(calls, [false, true], 'enabled strict still saves immediately')
  })

  await test('manual save still saves with default-off autosave', async () => {
    const { p } = page()
    assert.equal(p.autoSaveEnabled, false, 'default preference is off')
    Object.assign(p, {
      currentDocumentId: 1,
      currentBranchId: 2,
      hasData: true,
      univerAPI: {},
      agentLocked: false,
      persistBusy: false,
      pendingChanges: [{ changeId: 'local-1' }]
    })
    const performed = []
    let flushed = 0
    p.performAutosaveWorkingState = strict => { performed.push(strict); return Promise.resolve({ code: 200, data: {} }) }
    p.flushManualChanges = () => { flushed++ }
    await p.saveCurrentWorkbook(false)
    assert.deepEqual(performed, [true], 'manual save must call the save implementation directly')
    assert.equal(flushed, 1, 'manual save still flushes captured manual changes first')
    assert.equal(p.$modal.successes.length, 0)
  })

  // ---------------- D. 阻止点：切换工作簿 / 版本管理 / 历史预览 / beforeunload ----------------
  await test('loadDocument blocks the switch when off by default with unsaved changes (pending or 2s-window)', () => {
    const { p } = page()
    assert.equal(p.autoSaveEnabled, false, 'default preference is off')
    p.currentDocumentId = 1
    p.agentLocked = false
    p.persistBusy = false
    p.historyPreview = false
    let switches = 0
    p.runPersistTask = () => { switches++; return Promise.resolve() }
    p.pendingChanges = [{ changeId: 'local-1' }]
    p.loadDocument({ workbookId: 2 })
    assert.equal(switches, 0)
    assert.equal(p.workspaceGeneration, 0)
    assert.equal(p.$modal.warnings.length, 1)
    assert.equal(p.$modal.warnings[0], pref.UNSAVED_BLOCK_MESSAGE)

    const windowCtx = page()
    windowCtx.p.autoSaveEnabled = false
    windowCtx.p.currentDocumentId = 1
    windowCtx.p.pendingChanges = []
    windowCtx.p.manualCommands = [{ id: 'sheet.command.set-cell' }] // 尚未被 2s 合并
    windowCtx.p.runPersistTask = () => { switches++; return Promise.resolve() }
    windowCtx.p.loadDocument({ workbookId: 2 })
    assert.equal(windowCtx.p.$modal.warnings.length, 1, 'unflushed manual commands must also block')
    assert.equal(windowCtx.p.workspaceGeneration, 0)
  })

  await test('loadDocument still switches when enabled or clean', () => {
    const { p } = page()
    p.autoSaveEnabled = true
    p.currentDocumentId = 1
    p.pendingChanges = [{ changeId: 'local-1' }]
    let switches = 0
    p.runPersistTask = () => { switches++; return Promise.resolve() }
    p.loadDocument({ workbookId: 2 })
    assert.equal(switches, 1, 'enabled keeps the existing switch flow')
    assert.equal(p.$modal.warnings.length, 0)

    const clean = page()
    clean.p.autoSaveEnabled = false
    clean.p.currentDocumentId = 1
    clean.p.pendingChanges = []
    clean.p.manualCommands = []
    clean.p.runPersistTask = () => { switches++; return Promise.resolve() }
    clean.p.loadDocument({ workbookId: 2 })
    assert.equal(clean.p.$modal.warnings.length, 0)
    assert.equal(switches, 2)
  })

  await test('openVersionDialog blocks when disabled with unsaved changes', async () => {
    const { p } = page()
    p.autoSaveEnabled = false
    p.currentDocumentId = 1
    p.pendingChanges = [{ changeId: 'local-1' }]
    p.loadVersionStatus = async () => {}
    p.loadBranches = async () => {}
    await p.openVersionDialog()
    assert.equal(p.versionDialogVisible, false)
    assert.equal(p.$modal.warnings.length, 1)
    assert.equal(p.$modal.warnings[0], pref.UNSAVED_BLOCK_MESSAGE)
  })

  await test('previewVersion blocks when disabled with unsaved changes', () => {
    const { p } = page()
    p.autoSaveEnabled = false
    p.currentDocumentId = 1
    p.pendingChanges = [{ changeId: 'local-1' }]
    let identityCalls = 0
    p.workspaceIdentity = () => { identityCalls++; return { workbookId: 1, branchId: 2 } }
    p.previewVersion({ commitId: 'c1' })
    assert.equal(identityCalls, 0, 'must block before any history request')
    assert.equal(p.$modal.warnings.length, 1)
    assert.equal(p.$modal.warnings[0], pref.UNSAVED_BLOCK_MESSAGE)
  })

  await test('beforeunload prompts only when off with unsaved changes', () => {
    const { p } = page()
    assert.equal(p.autoSaveEnabled, false, 'default preference is off')
    p.pendingChanges = [{ changeId: 'local-1' }]
    const event = { defaultPrevented: false, returnValue: '', preventDefault() { this.defaultPrevented = true } }
    assert.equal(p.onBeforeUnload(event), pref.UNSAVED_BLOCK_MESSAGE)
    assert.equal(event.defaultPrevented, true)
    assert.equal(event.returnValue, pref.UNSAVED_BLOCK_MESSAGE)

    const enabled = page().p
    enabled.autoSaveEnabled = true // 默认关闭：显式开启后 beforeunload 不介入
    const enabledEvent = { defaultPrevented: false, returnValue: '', preventDefault() { this.defaultPrevented = true } }
    enabled.pendingChanges = [{ changeId: 'local-1' }]
    assert.equal(enabled.onBeforeUnload(enabledEvent), undefined)
    assert.equal(enabledEvent.defaultPrevented, false)

    const clean = page().p
    clean.autoSaveEnabled = false
    clean.pendingChanges = []
    const cleanEvent = { defaultPrevented: false, returnValue: '', preventDefault() { this.defaultPrevented = true } }
    assert.equal(clean.onBeforeUnload(cleanEvent), undefined)
    assert.equal(cleanEvent.defaultPrevented, false)
  })

  // ---------------- E. 源码级护栏（防止实现回退到静默自动保存/静默切换） ----------------
  await test('index.vue wires toolbar/switch/listeners and guards the documented entry points', () => {
    const source = fs.readFileSync(vueFile, 'utf8')
    assert.ok(source.includes("from './agent-autosave-preference'"), 'preference module must be imported')
    assert.ok(source.includes('v-model="autoSaveEnabled"'), 'toolbar must bind the switch')
    assert.ok(source.includes('自动保存'), 'toolbar must label the switch')
    assert.ok(source.includes('autoSaveEnabled: readAutoSaveEnabled(resolveAutoSaveStorage())'), 'data must read the persisted preference')
    assert.ok(source.includes('v-if="!autoSaveEnabled"'), 'off state must render the visible reminder')
    assert.ok(source.includes('自动保存已关闭，请记得手动保存'), 'off state must show the manual-save reminder text')
    assert.ok(source.includes('onAutoSaveChange'), 'switch must write the preference')
    assert.ok(source.includes("addEventListener('beforeunload'"), 'mounted must register beforeunload')
    assert.ok(source.includes("removeEventListener('beforeunload'"), 'beforeDestroy must remove beforeunload')

    // autosaveWorkingState：开关判定必须是函数体第一条逻辑，且在 timer/perform 之前直接返回。
    const autosaveStart = source.indexOf('autosaveWorkingState(strict) {')
    const autosaveEnd = source.indexOf('performAutosaveWorkingState(strict) {', autosaveStart)
    assert.ok(autosaveStart >= 0 && autosaveEnd > autosaveStart, 'autosaveWorkingState must exist')
    const autosaveBody = source.slice(autosaveStart, autosaveEnd)
    const guardIndex = autosaveBody.indexOf('if (this.autoSaveEnabled === false) return Promise.resolve()')
    const timerIndex = autosaveBody.indexOf('setTimeout')
    const performIndex = autosaveBody.indexOf('this.performAutosaveWorkingState(')
    assert.ok(guardIndex >= 0, 'disabled branch must exist')
    assert.ok(guardIndex < timerIndex && guardIndex < performIndex, 'disabled branch must precede timer/perform')

    // 手动保存不经过开关判定
    const saveStart = source.indexOf('saveCurrentWorkbook(showMsg) {')
    const saveBody = source.slice(saveStart, saveStart + 1800)
    assert.ok(saveStart >= 0)
    assert.ok(saveBody.includes('this.performAutosaveWorkingState(true)'), 'manual save must bypass the switch')
    assert.ok(!saveBody.includes('this.autosaveWorkingState(true)'), 'manual save must not depend on strict autosave')

    // 阻止点：三个入口都必须调用共享判定与固定文案
    for (const marker of ['loadDocument(doc) {', 'openVersionDialog() {', 'previewVersion(row) {']) {
      const start = source.indexOf(marker)
      assert.ok(start >= 0, marker + ' must exist')
      const chunk = source.slice(start, start + 1200)
      assert.ok(chunk.includes('shouldBlockForUnsaved'), marker + ' must use shouldBlockForUnsaved')
      assert.ok(chunk.includes('UNSAVED_BLOCK_MESSAGE'), marker + ' must show the fixed message')
    }
  })

  console.log(JSON.stringify({ passed, failures, scope: 'AUTOSAVE_TOGGLE_VM_SANDBOX_NO_BROWSER_NO_BACKEND_NO_NETWORK' }))
  process.exitCode = failures ? 1 : 0
})().catch(e => { console.error(e); process.exitCode = 1 })
