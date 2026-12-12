const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert')
const root = path.resolve(__dirname, '../..')
const babel = require(path.join(root, 'node_modules/@babel/core'))
const plugin = require(path.join(root, 'node_modules/@babel/plugin-transform-modules-commonjs'))
let passed = 0

function loadModule(rel, mocks = {}) {
  const file = path.join(root, 'src/views/application/agentReport', rel)
  const source = fs.readFileSync(file, 'utf8')
  const code = babel.transformSync(source, { configFile: false, babelrc: false, plugins: [plugin] }).code
  const moduleObject = { exports: {} }
  vm.runInNewContext(code, {
    module: moduleObject, exports: moduleObject.exports, console,
    require(name) { if (mocks[name]) return mocks[name]; throw Error('unexpected require ' + name) }
  })
  return moduleObject.exports
}

async function test(name, fn) { await fn(); passed++; console.log('PASS ' + name) }

;(async () => {
  // ---- pure workbook-scope module ----
  const schema = loadModule('ai-action-schema.js')
  const ws = loadModule('agent-workbook-scope.js', { './ai-action-schema': schema })
  const snapshot = {
    sheetOrder: ['s2', 's0', 's1'],
    sheets: {
      s0: { id: 's0', name: 'A', rowCount: 10, columnCount: 5 },
      s1: { id: 's1', name: 'B', rowCount: 3, columnCount: 26 },
      s2: { id: 's2', name: 'C', rowCount: 1, columnCount: 1 }
    }
  }

  await test('fullTableRange is A1 full rectangle', () => {
    assert.equal(ws.fullTableRange(10, 5), 'A1:E10')
    assert.equal(ws.fullTableRange(3, 26), 'A1:Z3')
    assert.equal(ws.fullTableRange(1, 1), 'A1:A1')
    assert.throws(() => ws.fullTableRange(0, 5))
    assert.throws(() => ws.fullTableRange(5, 0))
  })

  await test('buildWorkbookScopes emits one full rectangle per sheet in sheetOrder', () => {
    const scopes = ws.buildWorkbookScopes(snapshot)
    assert.deepEqual(scopes, [
      { sheetId: 's2', range: 'A1:A1' },
      { sheetId: 's0', range: 'A1:E10' },
      { sheetId: 's1', range: 'A1:Z3' }
    ])
  })

  await test('validateWorkbookScopes accepts exact set and rejects subset/duplicate/non-full', () => {
    assert.equal(ws.validateWorkbookScopes(ws.buildWorkbookScopes(snapshot), snapshot), null)
    assert.ok(ws.validateWorkbookScopes([{ sheetId: 's0', range: 'A1:E10' }], snapshot).indexOf('WRITE_SCOPE_REQUIRED') >= 0)
    assert.ok(ws.validateWorkbookScopes([{ sheetId: 's0', range: 'A1:E10' }, { sheetId: 's0', range: 'A1:Z3' }, { sheetId: 's2', range: 'A1:A1' }], snapshot).indexOf('重复') >= 0)
    assert.ok(ws.validateWorkbookScopes([{ sheetId: 's2', range: 'A1:A1' }, { sheetId: 's0', range: 'A1:E9' }, { sheetId: 's1', range: 'A1:Z3' }], snapshot).indexOf('全表矩形') >= 0)
  })

  // ---- AgentTaskPanel integration (capture + scopeMode passthrough) ----
  // 阶段 2B：AgentTaskPanel 新增 ../agent-query-view 依赖（纯展示工具）。
  const queryView = loadModule('agent-query-view.js')
  let capturedRequest = null
  const workbookAuthorization = { identity: 'id', activeSheetId: 's0', writeScopes: [{ sheetId: 's0', range: 'A1:E10' }], scopeMode: 'workbook' }
  const panelFile = path.join(root, 'src/views/application/agentReport/components/AgentTaskPanel.vue')
  const panelModule = { exports: {} }
  vm.runInNewContext(babel.transformSync(fs.readFileSync(panelFile, 'utf8').match(/<script>([\s\S]*?)<\/script>/)[1], { configFile: false, babelrc: false, plugins: [plugin] }).code, {
    module: panelModule, exports: panelModule.exports, console, setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {}, sessionStorage: { setItem() {}, removeItem() {}, getItem() {} },
    require(name) {
      if (name === '@/api/ai/agent') return {}
      if (name === '@/api/ai/dataset') return {}
      if (name === '../change-capture') return { createOperationId: () => 'stable-request' }
      if (name === '../controlled-write-executor') return { classifyAiActions: () => 'controlled-values', submitControlledCall: () => {}, createOrResolveControlledRun: async (kind, request) => { capturedRequest = request; return { runId: 'run-1', workbookId: request.workbookId, version: 1, status: 'QUEUED', kind } }, resolveControlledCreation: async () => { throw Error('unresolved') } }
      if (name === './ReadDisplayResult.vue') return {}
      if (name === '../agent-query-view') return queryView
      throw Error(name)
    }
  })
  const component = panelModule.exports.default

  function panel() {
    const p = { ...component.data(), workbookId: 1, $emit() {}, busy: false,
      workspace: { lock() {}, captureAuthorization: () => ({ identity: 'sel' }), captureWorkbookAuthorization: () => workbookAuthorization, prepare: async () => ({ branchId: 2, revision: 'rev', loadedRevision: 'loaded', draftVersion: 0, branchVersion: 1, activeSheetId: 's0', writeScopes: workbookAuthorization.writeScopes, scopeMode: 'workbook' }) } }
    for (const [k, v] of Object.entries(component.methods)) p[k] = v.bind(p)
    p.controlledWritesEnabled = p.ordinaryWritesEnabled = p.resultWritesEnabled = true
    p.enabled = true
    return p
  }

  await test('captureWorkbookWriteAuthorization forwards frozen workbook authorization', () => {
    const p = panel()
    const auth = p.captureWorkbookWriteAuthorization()
    assert.equal(auth.workspace.scopeMode, 'workbook')
    assert.equal(auth.allowOverwrite, p.allowOverwrite)
  })

  await test('startActions passes scopeMode into the creation request', async () => {
    const p = panel()
    capturedRequest = null
    await p.startActions([{ type: 'setCellForCell' }], null, p.captureWorkbookWriteAuthorization(), 'req-1', 'goal')
    assert.ok(capturedRequest, 'creation request must be captured')
    assert.equal(capturedRequest.scopeMode, 'workbook')
    assert.equal(capturedRequest.entryPoint, 'ordinary-ai')
  })

  await test('start captures workbook authorization before prepare and forwards scopeMode', async () => {
    const p = panel()
    let prepareArg = null
    p.workspace.prepare = async (arg) => { prepareArg = arg; return { branchId: 2, revision: 'rev', loadedRevision: 'loaded', draftVersion: 0, branchVersion: 1, activeSheetId: 's0', writeScopes: workbookAuthorization.writeScopes, scopeMode: 'workbook' } }
    p.workspace.captureReadSelection = () => ({ sheetId: 's0', range: 'A1' })
    capturedRequest = null
    await p.start('goal')
    assert.ok(prepareArg, 'prepare must receive the frozen workbook authorization')
    assert.equal(prepareArg.scopeMode, 'workbook')
    assert.equal(capturedRequest.scopeMode, 'workbook')
    assert.equal(capturedRequest.entryPoint, undefined)
    assert.ok(capturedRequest.writeScopes)
  })

  console.log(JSON.stringify({ passed, failures: 0, realBrowser: false }))
})().catch(e => { console.error(e); process.exitCode = 1 })
