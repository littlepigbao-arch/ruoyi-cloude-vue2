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
    module: moduleObject, exports: moduleObject.exports, console, process: { env: {} },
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
  const agentApi = {}
  vm.runInNewContext(babel.transformSync(fs.readFileSync(panelFile, 'utf8').match(/<script>([\s\S]*?)<\/script>/)[1], { configFile: false, babelrc: false, plugins: [plugin] }).code, {
    module: panelModule, exports: panelModule.exports, console, setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {}, sessionStorage: { setItem() {}, removeItem() {}, getItem() {} },
    require(name) {
      if (name === '@/api/ai/agent') return agentApi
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
    assert.equal(capturedRequest.allowOverwrite, false)
    assert.ok(capturedRequest.writeScopes)
  })

  function pendingPanel(status = 'WAITING_USER') {
    const p = panel()
    p.run = { runId: 'original', workbookId: 1, version: 2, status,
      overwriteRequest: { token: 'one-use', sheetName: '工作表1', range: 'A1:B74', occupiedCount: 1 } }
    for (const name of ['activeRun', 'overwriteRequest', 'statusLabel']) {
      Object.defineProperty(p, name, { get: component.computed[name].bind(p) })
    }
    return p
  }

  await test('run and workspace calls have a three-minute budget, independent calls retain the original timeout', async () => {
    const timeouts = []
    const api = loadModule('../../../api/ai/agent.js', {
      axios: { create: defaults => ({ request: async config => {
        timeouts.push(config.timeout || defaults.timeout)
        return { data: { code: 200 } }
      } }) },
      '@/utils/auth': { getToken: () => '' }
    })
    for (const path of ['/runs', '/runs/id', '/runs/id/controlled-results', '/workspace/1', '/capabilities', '/batch-plans', '/runs/id/lease-heartbeat']) {
      await api.agentRequest(path)
    }
    assert.deepEqual(timeouts, [180000, 180000, 180000, 180000, 60000, 60000, 60000])
  })

  await test('terminal draft synchronization does not wait for an unavailable event log', async () => {
    const p = pendingPanel('EXECUTING')
    let rejectTrace
    agentApi.getAgent = async () => ({ ...p.run, status: 'COMPLETED', version: 3 })
    agentApi.agentRequest = () => new Promise((resolve, reject) => { rejectTrace = reject })
    let synced = false
    p.workspace.reload = async () => { synced = true }
    await p.poll()
    assert.equal(synced, true)
    assert.equal(p.syncRequired, false)
    rejectTrace(Object.assign(Error('timeout'), { code: 'ECONNABORTED' }))
    await Promise.resolve()
    await Promise.resolve()
    assert.ok(p.eventsError.includes('超时'))
    assert.equal(p.error, '')
  })

  await test('lease heartbeat is lightweight and single-flight even when the previous run responds late', async () => {
    const p = pendingPanel('EXECUTING')
    p.run.fencingToken = 8
    const calls = []
    agentApi.agentRequest = (path, body) => new Promise((resolve, reject) => calls.push({ path, body, resolve, reject }))
    const first = p.renewLease()
    await p.renewLease()
    assert.equal(calls.length, 1)
    assert.equal(calls[0].path, '/runs/original/lease-heartbeat')
    assert.deepEqual(calls[0].body, { fencingToken: 8, lightweight: true })
    p.beginStateChange()
    p.run = { runId: 'second', status: 'EXECUTING', fencingToken: 9 }
    const second = p.renewLease()
    calls[0].reject(Error('old lease'))
    await first
    await p.renewLease()
    assert.equal(calls.length, 2)
    assert.equal(p.error, '')
    calls[1].reject(Object.assign(Error('timeout'), { code: 'ECONNABORTED' }))
    await second
    assert.equal(p.heartbeatDelayed, true)
    agentApi.agentRequest = async () => ({})
    await p.renewLease()
    assert.equal(p.heartbeatDelayed, false)
  })

  await test('progress retries clear only transient network hints and retain unknown write results', async () => {
    const p = pendingPanel('EXECUTING')
    p.error = 'RESULT_UNKNOWN: 核实写入'
    agentApi.getAgent = async () => { throw Object.assign(Error('timeout'), { code: 'ECONNABORTED' }) }
    await p.poll()
    assert.equal(p.pollDelayed, true)
    agentApi.getAgent = async () => ({ ...p.run, version: 3 })
    agentApi.agentRequest = async () => []
    await p.poll()
    assert.equal(p.pollDelayed, false)
    assert.equal(p.error, 'RESULT_UNKNOWN: 核实写入')
    p.run.call = { status: 'PENDING', transportVersion: 2 }
    agentApi.agentRequest = async path => {
      if (path.endsWith('/controlled-claims')) throw Object.assign(Error('claim timeout'), { code: 'ECONNABORTED' })
      return []
    }
    await p.poll()
    assert.equal(p.pollDelayed, false)
    assert.equal(p.error, 'claim timeout')
  })

  await test('task mode keeps explicit advance permission separate from single-use confirmation', async () => {
    const p = panel()
    p.embeddedMode = true
    p.viewMode = 'task'
    assert.equal(component.computed.askBeforeOverwrite.call(p), true)
    p.allowOverwrite = true
    assert.equal(component.computed.askBeforeOverwrite.call(p), true)
    await p.start('goal')
    assert.equal(capturedRequest.allowOverwrite, true)
  })

  await test('only waiting and paused runs with a bound overwrite token prompt', () => {
    const p = pendingPanel('PAUSED')
    assert.equal(p.statusLabel, '等待确认覆盖')
    assert.equal(p.overwriteRequest.range, 'A1:B74')
    p.run.status = 'CANCELLED'
    assert.equal(p.overwriteRequest, null)
    p.run.status = 'WAITING_USER'
    delete p.run.overwriteRequest.token
    assert.equal(p.overwriteRequest, null)
    assert.equal(p.statusLabel, '等待补充')
  })

  await test('explicit confirmation resumes only this run exactly once without authorizing future writes', async () => {
    const p = pendingPanel()
    const requests = []
    let scheduled = 0
    p.schedule = () => scheduled++
    agentApi.agentRequest = async (path, body) => {
      requests.push({ path, body })
      return { runId: 'original', workbookId: 1, version: 3, status: 'EXECUTING' }
    }
    await Promise.all([p.confirmOverwrite(), p.confirmOverwrite()])
    await p.confirmOverwrite()
    assert.deepEqual(requests, [{ path: '/runs/original/confirm-overwrite', body: { token: 'one-use' } }])
    assert.equal(scheduled, 1)
    assert.equal(p.allowOverwrite, false)
    assert.equal(p.operating, false)
    assert.equal(p.overwriteRequest, null)
  })

  await test('declining the overwrite stops the pending run and releases protection after sync', async () => {
    const p = pendingPanel()
    const paths = []
    const stopped = { runId: 'original', workbookId: 1, version: 3, status: 'CANCELLED' }
    agentApi.agentRequest = async path => { paths.push(path); return stopped }
    agentApi.getAgent = async () => stopped
    p.workspace.reload = async () => {}
    await p.stop()
    assert.deepEqual(paths, ['/runs/original/cancel'])
    assert.equal(p.syncRequired, false)
    assert.equal(p.run.status, 'CANCELLED')
  })

  await test('lost confirmation response triggers a state read without replay', async () => {
    const p = pendingPanel()
    let attempts = 0
    agentApi.agentRequest = async () => { attempts++; throw Error('timeout') }
    agentApi.getAgent = async () => ({ runId: 'original', workbookId: 1, version: 3, status: 'EXECUTING' })
    await p.confirmOverwrite()
    assert.equal(attempts, 1)
    assert.equal(p.run.status, 'EXECUTING')
    assert.equal(p.syncRequired, true)
  })

  await test('late confirmation response cannot resume a different workspace', async () => {
    const p = pendingPanel()
    let finish
    agentApi.agentRequest = () => new Promise(resolve => { finish = resolve })
    const pending = p.confirmOverwrite()
    p.workbookId = 2
    p.generation++
    p.run = null
    finish({ runId: 'original', workbookId: 1, version: 3, status: 'EXECUTING' })
    await pending
    assert.equal(p.run, null)
  })

  console.log(JSON.stringify({ passed, failures: 0, realBrowser: false }))
})().catch(e => { console.error(e); process.exitCode = 1 })
