'use strict'
// 阶段 2B 前端回归：快照兜底截断标记、普通聊天 queryResult 渲染/版本透传、任务模式 query_rows 展示。
// 真实组件方法 + 纯函数；不启动浏览器、不连后端。
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const assert = require('assert')

const root = path.resolve(__dirname, '../..')
const babel = require(path.join(root, 'node_modules/@babel/core'))
const plugin = require(path.join(root, 'node_modules/@babel/plugin-transform-modules-commonjs'))
let passed = 0

async function test(name, fn) {
  await fn()
  passed++
  console.log('PASS ' + name)
}

function read(rel) {
  return fs.readFileSync(path.join(root, 'src/views/application/agentReport', rel), 'utf8')
}

function loadModule(rel, mocks = {}) {
  const source = read(rel)
  const code = babel.transformSync(source, { configFile: false, babelrc: false, plugins: [plugin] }).code
  const moduleObject = { exports: {} }
  vm.runInNewContext(code, {
    module: moduleObject,
    exports: moduleObject.exports,
    console,
    require(name) {
      if (mocks[name]) return mocks[name]
      throw Error('unexpected require ' + name)
    }
  })
  return moduleObject.exports
}

function loadComponent(rel, mocks) {
  const source = read(rel).match(/<script>([\s\S]*?)<\/script>/)[1]
  const code = babel.transformSync(source, { configFile: false, babelrc: false, plugins: [plugin] }).code
  const moduleObject = { exports: {} }
  vm.runInNewContext(code, {
    module: moduleObject,
    exports: moduleObject.exports,
    console,
    setTimeout: () => 0,
    clearTimeout() {},
    setInterval: () => 0,
    clearInterval() {},
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    window: {},
    require(name) {
      if (mocks[name]) return mocks[name]
      throw Error('unexpected require ' + name)
    }
  })
  return moduleObject.exports.default
}

// 真实 src/api/ai/chat.js（只替换 axios/token/mock 依赖），验证 409 错误分类依赖的 status/msg 透传。
function loadChatApi(state) {
  const source = fs.readFileSync(path.join(root, 'src/api/ai/chat.js'), 'utf8')
  const code = babel.transformSync(source, { configFile: false, babelrc: false, plugins: [plugin] }).code
  const moduleObject = { exports: {} }
  vm.runInNewContext(code, {
    module: moduleObject,
    exports: moduleObject.exports,
    console,
    process: { env: { VUE_APP_BASE_API: '/dev-api' } },
    require(name) {
      if (name === 'axios') {
        return {
          create: () => ({
            interceptors: { request: { use() {} }, response: { use() {} } },
            post: async (url, payload) => {
              state.calls.push({ url, payload })
              if (state.error) throw state.error
              return state.response
            }
          })
        }
      }
      if (name === '@/utils/auth') return { getToken: () => 'token-x' }
      if (name === '@/views/application/agentReport/ai-mock-parser') return { mockParse: () => ({ reply: '', actions: [] }) }
      throw Error('unexpected require ' + name)
    }
  })
  return moduleObject.exports
}

; (async () => {
  const view = loadModule('agent-query-view.js')

  // ---------------- A. 快照兜底截断标记 ----------------
  await test('snapshot mark fields match backend constants', () => {
    assert.equal(view.SNAPSHOT_TRUNCATED_FIELD, 'snapshotTruncated')
    assert.equal(view.SNAPSHOT_TRUNCATED_REASON_FIELD, 'snapshotTruncatedReason')
    assert.equal(view.MANUAL_SNAPSHOT_TRUNCATION_REASON, 'workbook.save 失败后按 5000 行 × 500 列兜底导出，可能缺尾')
  })

  await test('markSnapshotTruncated writes top-level marker without touching other fields', () => {
    const snapshot = { id: 'w', sheetOrder: ['s'], sheets: { s: { cellData: {} } } }
    const marked = view.markSnapshotTruncated(snapshot)
    assert.strictEqual(marked, snapshot)
    assert.equal(snapshot.snapshotTruncated, true)
    assert.equal(snapshot.snapshotTruncatedReason, view.MANUAL_SNAPSHOT_TRUNCATION_REASON)
    assert.deepEqual(snapshot.sheets, { s: { cellData: {} } })
    assert.equal(view.markSnapshotTruncated(null), null)
  })

  await test('index.vue marks only manualSnapshot fallback, not normal save path', () => {
    const source = read('index.vue')
    const manualStart = source.indexOf('manualSnapshot() {')
    const manualEnd = source.indexOf('convertUniverSnapshotToXlsx', manualStart)
    assert.ok(manualStart >= 0, 'manualSnapshot() must exist')
    const manual = source.slice(manualStart, manualEnd)
    assert.ok(manual.includes('markSnapshotTruncated('), 'manualSnapshot must call markSnapshotTruncated')
    assert.ok(manual.includes('MANUAL_SNAPSHOT_TRUNCATION_REASON'), 'manualSnapshot must use the shared reason constant')

    const getStart = source.indexOf('getSnapshot() {')
    assert.ok(getStart >= 0, 'getSnapshot() must exist')
    const getBody = source.slice(getStart, getStart + 1400)
    assert.ok(getBody.includes('workbook.save()'), 'normal path must still prefer workbook.save()')
    assert.ok(!getBody.includes('markSnapshotTruncated'), 'normal save path must not be marked truncated')
  })

  // ---------------- B. 普通聊天透传与 queryResult 视图 ----------------
  await test('buildChatQueryFields forwards valid branchId/loadedRevision and omits missing values', () => {
    assert.deepEqual(view.buildChatQueryFields({ branchId: 7, loadedRevision: ' loaded-x ' }),
      { branchId: 7, loadedRevision: 'loaded-x' })
    assert.deepEqual(view.buildChatQueryFields({ branchId: '9', loadedRevision: 'r' }), { branchId: '9', loadedRevision: 'r' })
    assert.deepEqual(view.buildChatQueryFields({ branchId: 0, loadedRevision: '' }), {})
    assert.deepEqual(view.buildChatQueryFields({ branchId: null, loadedRevision: null }), {})
    assert.deepEqual(view.buildChatQueryFields(null), {})
  })

  await test('buildQueryResultView returns null for legacy responses and maps hits/version', () => {
    assert.equal(view.buildQueryResultView(undefined), null)
    assert.equal(view.buildQueryResultView(null), null)
    assert.equal(view.buildQueryResultView({}), null)
    const result = view.buildQueryResultView({
      status: 'COMPLETE', complete: true,
      totals: { matched: 2, returned: 2 },
      source: { revision: 'rev-1234567890abcdef', versionMatch: false, clientLoadedRevision: 'old-revision-1' },
      hits: [{ sheetId: 's1', sheetName: 'Sheet1', address: 'B2', matchedValue: '007', values: { A: 'P1', C: 12 } }]
    })
    assert.equal(result.complete, true)
    assert.equal(result.matched, 2)
    assert.equal(result.returned, 1)
    assert.equal(result.pageLabel, '命中 2 条，已返回 1 条')
    assert.equal(result.hits[0].address, 'B2')
    assert.equal(result.hits[0].matchedValue, '007')
    assert.deepEqual(result.hits[0].values, [{ label: 'A', value: 'P1' }, { label: 'C', value: '12' }])
    assert.equal(result.versionMatch, false)
    assert.equal(result.revisionShort, 'rev-12345678…')
  })

  await test('buildQueryResultView keeps incomplete reason and truncation flag', () => {
    const result = view.buildQueryResultView({
      status: 'INCOMPLETE', complete: false, reason: 'SOURCE_TRUNCATED: 来源快照被裁剪',
      totals: { matched: 1 }, source: { revision: 'r1', truncated: true }, hits: []
    })
    assert.equal(result.complete, false)
    assert.ok(result.reason.indexOf('SOURCE_TRUNCATED') >= 0)
    assert.equal(result.truncated, true)
    assert.equal(result.matched, 1)
    assert.equal(result.hits.length, 0)
  })

  await test('buildQueryRowsView limits hits and exposes incomplete reason', () => {
    const hits = Array.from({ length: 8 }, (_, i) => ({ sheetName: 'S', address: 'A' + (i + 2), matchedValue: 'v' + i, values: {} }))
    const summary = {
      status: 'COMPLETE', complete: true, totals: { matched: 8, returned: 8 },
      source: { revision: 'r' }, hits
    }
    const result = view.buildQueryRowsView(summary)
    assert.equal(result.hits.length, 5)
    assert.equal(result.truncated, true)
    assert.equal(result.pageLabel, '命中 8 条，已返回 5 条')
    const incomplete = view.buildQueryRowsView({
      status: 'INCOMPLETE', complete: false, reason: 'QUERY_TIMEOUT', totals: { matched: 0 }, hits: []
    })
    assert.equal(incomplete.complete, false)
    assert.equal(incomplete.reason, 'QUERY_TIMEOUT')
    assert.equal(view.buildQueryRowsView(null), null)
  })

  // ---------------- C. AiChatPanel 组件方法 ----------------
  let sentPayload = null
  let nextResponse = null
  let queryPageResponse = null
  let queryPageError = null
  const queryPageCalls = []
  const chatPanel = loadComponent('components/AiChatPanel.vue', {
    '@/api/ai/chat': {
      sendChat: async (payload) => { sentPayload = payload; return nextResponse },
      getHistory: async () => ({ code: 200, data: [] }),
      queryChatPage: async (payload) => {
        queryPageCalls.push(payload)
        if (queryPageError) throw queryPageError
        return queryPageResponse
      }
    },
    '../univer-context': { collectContext: () => ({ workbookName: 'w', sheets: [] }) },
    '../univer-action-executor': { executeActions: () => ({ results: [], summary: { ok: 0, failed: 0, skipped: 0 }, notes: [] }) },
    '../change-capture': { createOperationId: () => 'op-1' },
    '../controlled-write-executor': { classifyAiActions: () => 'read-display' },
    './ReadDisplayResult.vue': {},
    './AgentTaskPanel.vue': {},
    '../agent-query-view': view
  })

  function makeChatPanel(workspace) {
    const instance = Object.assign(chatPanel.data(), {
      workbook: { id: 'w' }, workbookId: 1, univerAPI: {}, readOnly: false, agentLocked: false,
      agentMode: false, input: '在 B 列查找 007', loading: false, messages: [], conversationId: null,
      useMock: false, allowMockFallback: true, largeDataMode: false, workbookStats: {},
      agentWorkspace: workspace,
      $refs: { agent: { controlledActions: [], captureWorkbookWriteAuthorization: () => null } },
      $emit() {},
      $set(object, key, value) { object[key] = value },
      $store: { getters: { id: 1 } }
    })
    for (const [name, fn] of Object.entries(chatPanel.methods)) instance[name] = fn.bind(instance)
    return instance
  }

  await test('chatQueryFields forwards workspace identity and omits missing values', () => {
    const withIdentity = makeChatPanel({ getIdentity: () => ({ branchId: 7 }), getLoadedRevision: () => 'loaded-x' })
    assert.deepEqual(withIdentity.chatQueryFields(), { branchId: 7, loadedRevision: 'loaded-x' })
    const withoutIdentity = makeChatPanel({})
    assert.deepEqual(withoutIdentity.chatQueryFields(), {})
    const broken = makeChatPanel({ getIdentity: () => { throw Error('gone') }, getLoadedRevision: () => { throw Error('gone') } })
    assert.deepEqual(broken.chatQueryFields(), {})
  })

  await test('send() spreads branchId/loadedRevision into sendChat payload', async () => {
    const panel = makeChatPanel({ getIdentity: () => ({ branchId: 7 }), getLoadedRevision: () => 'loaded-x' })
    nextResponse = { data: { reply: '普通回答', actions: [] } }
    sentPayload = null
    await panel.send()
    assert.ok(sentPayload, 'sendChat must be called')
    assert.equal(sentPayload.branchId, 7)
    assert.equal(sentPayload.loadedRevision, 'loaded-x')
    assert.equal(sentPayload.message, '在 B 列查找 007')
  })

  await test('send() attaches queryResult view and keeps legacy response unchanged', async () => {
    const panel = makeChatPanel({ getIdentity: () => ({ branchId: 7 }), getLoadedRevision: () => 'loaded-x' })
    nextResponse = {
      data: {
        reply: '命中 2 条', actions: [], conversationId: 'c1',
        queryResult: {
          status: 'COMPLETE', complete: true, totals: { matched: 2, returned: 1 },
          source: { revision: 'rev-1', versionMatch: false, clientLoadedRevision: 'old-rev' },
          hits: [{ sheetName: 'Sheet1', address: 'B2', matchedValue: '007', values: { A: 'P1' } }]
        }
      }
    }
    await panel.send()
    const withResult = panel.messages[panel.messages.length - 1]
    assert.ok(withResult.queryResult, 'message must carry queryResult view')
    assert.equal(withResult.queryResult.matched, 2)
    assert.equal(withResult.queryResult.hits[0].address, 'B2')
    assert.equal(withResult.queryResult.versionMatch, false)

    const legacy = makeChatPanel({})
    nextResponse = { data: { reply: '旧响应', actions: [] } }
    await legacy.send()
    const withoutResult = legacy.messages[legacy.messages.length - 1]
    assert.equal(withoutResult.queryResult, null)
    assert.equal(withoutResult.content, '旧响应')
    assert.doesNotThrow(() => JSON.stringify(withoutResult))
  })

  await test('AiChatPanel template renders query card and load revision hook exists in index.vue', () => {
    const chatSource = read('components/AiChatPanel.vue')
    assert.ok(chatSource.includes('msg.queryResult'), 'template must render queryResult')
    assert.ok(chatSource.includes('query-card'), 'query card style/markup must exist')
    assert.ok(chatSource.includes('buildChatQueryFields'), 'send must use the shared field helper')
    assert.ok(chatSource.includes('...queryFields'), 'send payload must spread optional fields')
    const indexSource = read('index.vue')
    assert.ok(indexSource.includes('getLoadedRevision: () => this.loadedRevision'), 'workspace adapter must expose loadedRevision')
  })

  // ---------------- C2. 阶段 2B 复审 P2：服务端分页（POST /ai/chat/query） ----------------
  const QUERY_SPEC = {
    sheetIds: ['s1'], headerRow: 1, caseSensitive: true, trim: false,
    where: { column: { letter: 'A' }, op: 'equals', values: ['225A2330-010-001'] },
    returnColumns: [{ letter: 'B' }], pageSize: 20
  }

  function queryPage(opts) {
    const matched = opts.matched
    const offset = opts.offset || 0
    const pageSize = opts.pageSize || 20
    const count = opts.count
    const hits = Array.from({ length: count }, (_, i) => ({
      sheetId: 's1',
      sheetName: 'Sheet1',
      row: offset + i + 1,
      address: 'A' + (offset + i + 2),
      matchedColumn: 'A',
      matchedValue: 'v' + (offset + i),
      values: { B: 'b' + (offset + i) }
    }))
    return {
      status: 'COMPLETE',
      complete: true,
      totals: { matched, returned: count, scannedRows: matched, scannedCells: matched * 3, pageSize, offset },
      pages: { pageSize, offset, returned: count, nextCursor: opts.nextCursor === undefined ? null : opts.nextCursor },
      source: { revision: opts.revision || 'rev-1', digest: opts.digest || 'digest-1', truncated: false },
      query: Object.assign({}, QUERY_SPEC),
      hits,
      rules: { includeHiddenRows: true },
      warnings: []
    }
  }

  const page20of25 = queryPage({ matched: 25, offset: 0, count: 20, nextCursor: 'cursor-1' })
  const page5of25 = queryPage({ matched: 25, offset: 20, count: 5, nextCursor: null })

  const chatApiState = { response: null, error: null, calls: [] }
  const chatApi = loadChatApi(chatApiState)

  await test('queryChatPage posts /ai/chat/query and unwraps the R envelope', async () => {
    chatApiState.calls.length = 0
    chatApiState.error = null
    chatApiState.response = { code: 200, msg: 'ok', data: page20of25 }
    const result = await chatApi.queryChatPage({ workbookId: 7, spec: { where: QUERY_SPEC.where, cursor: 'cursor-1' } })
    assert.equal(chatApiState.calls.length, 1)
    assert.equal(chatApiState.calls[0].url, '/ai/chat/query')
    assert.deepEqual(chatApiState.calls[0].payload, { workbookId: 7, spec: { where: QUERY_SPEC.where, cursor: 'cursor-1' } })
    assert.equal(result.status, 'COMPLETE')
    assert.equal(result.pages.nextCursor, 'cursor-1')
    assert.equal(result.hits.length, 20)
  })

  await test('queryChatPage also accepts a bare queryResult body', async () => {
    chatApiState.error = null
    chatApiState.response = page5of25
    const result = await chatApi.queryChatPage({ workbookId: 7, spec: { where: QUERY_SPEC.where } })
    assert.equal(result.hits.length, 5)
    assert.equal(result.complete, true)
  })

  await test('queryChatPage maps HTTP 409 to an Error carrying status/msg for stale classification', async () => {
    chatApiState.response = null
    chatApiState.error = Object.assign(new Error('Request failed with status code 409'), {
      response: { status: 409, data: { code: 409, msg: 'QUERY_CURSOR_STALE: 来源版本已变化，请从第一页重新查询' } }
    })
    let caught = null
    try { await chatApi.queryChatPage({ workbookId: 7, spec: { where: QUERY_SPEC.where, cursor: 'old' } }) } catch (e) { caught = e }
    assert.ok(caught, 'must reject')
    assert.equal(caught.status, 409)
    assert.ok(caught.message.indexOf('QUERY_CURSOR_STALE') >= 0)
    assert.equal(view.classifyQueryPageError(caught).stale, true)
  })

  await test('queryChatPage rethrows business code 409 (invalid spec) without stale classification', async () => {
    chatApiState.error = null
    chatApiState.response = { code: 409, msg: 'QUERY_SPEC_INVALID: where 查询条件非法' }
    let caught = null
    try { await chatApi.queryChatPage({ workbookId: 7, spec: { where: {} } }) } catch (e) { caught = e }
    assert.ok(caught, 'must reject')
    assert.equal(caught.status, 409)
    assert.equal(view.classifyQueryPageError(caught).stale, false)
    chatApiState.response = { code: 200, msg: 'ok' }
    caught = null
    try { await chatApi.queryChatPage({ workbookId: 7, spec: { where: {} } }) } catch (e) { caught = e }
    assert.ok(caught, 'missing payload must reject')
    assert.ok(caught.message.indexOf('缺少查询结果') >= 0)
  })

  await test('buildQueryResultView keeps pages/query/totals/source.digest and computes hasMore/remaining', () => {
    const result = view.buildQueryResultView(page20of25)
    assert.equal(result.nextCursor, 'cursor-1')
    assert.equal(result.pages.nextCursor, 'cursor-1')
    assert.equal(result.pages.returned, 20)
    assert.equal(result.pageSize, 20)
    assert.equal(result.offset, 0)
    assert.equal(result.pageReturned, 20)
    assert.equal(result.returned, 20)
    assert.equal(result.matched, 25)
    assert.equal(result.remaining, 5)
    assert.equal(result.hasMore, true)
    assert.equal(result.pageLabel, '命中 25 条，已返回 20 条')
    assert.equal(result.totals.matched, 25)
    assert.equal(result.totals.returned, 20)
    assert.equal(result.query.where.op, 'equals')
    assert.equal(result.query.pageSize, 20)
    assert.equal(result.revision, 'rev-1')
    assert.equal(result.digest, 'digest-1')
    assert.equal(result.truncated, false)
  })

  await test('appendQueryPage merges 25 hits in 20+5 pages without duplicates or omissions', () => {
    const first = view.buildQueryResultView(page20of25)
    const merged = view.appendQueryPage(first, page5of25)
    assert.equal(merged.stale, false)
    assert.equal(merged.applied, true)
    assert.equal(merged.added, 5)
    assert.equal(merged.view.hits.length, 25)
    assert.equal(merged.view.returned, 25)
    assert.equal(merged.view.remaining, 0)
    assert.equal(merged.view.hasMore, false)
    assert.equal(merged.view.nextCursor, '')
    assert.equal(merged.view.pageLabel, '命中 25 条，已返回 25 条')
    const addresses = merged.view.hits.map((hit) => hit.address)
    assert.equal(new Set(addresses).size, 25, 'addresses must be unique')
    assert.equal(addresses[0], 'A2')
    assert.equal(addresses[24], 'A26')
    // 纯函数：原视图不被修改
    assert.equal(first.hits.length, 20)
    assert.equal(first.hasMore, true)
  })

  await test('appendQueryPage walks 45 hits through three pages (20/20/5)', () => {
    const first = view.buildQueryResultView(queryPage({ matched: 45, offset: 0, count: 20, nextCursor: 'c1' }))
    const second = view.appendQueryPage(first, queryPage({ matched: 45, offset: 20, count: 20, nextCursor: 'c2' }))
    assert.equal(second.stale, false)
    assert.equal(second.view.returned, 40)
    assert.equal(second.view.remaining, 5)
    assert.equal(second.view.hasMore, true)
    assert.equal(second.view.nextCursor, 'c2')
    assert.equal(second.view.pageLabel, '命中 45 条，已返回 40 条')
    const third = view.appendQueryPage(second.view, queryPage({ matched: 45, offset: 40, count: 5, nextCursor: null }))
    assert.equal(third.view.hits.length, 45)
    assert.equal(third.view.returned, 45)
    assert.equal(third.view.remaining, 0)
    assert.equal(third.view.hasMore, false)
    assert.equal(third.view.nextCursor, '')
    const addresses = third.view.hits.map((hit) => hit.address)
    assert.equal(new Set(addresses).size, 45)
    assert.equal(addresses[0], 'A2')
    assert.equal(addresses[44], 'A46')
  })

  await test('appendQueryPage dedupes by sheetId+address instead of appending twice', () => {
    const first = view.buildQueryResultView(queryPage({ matched: 25, offset: 0, count: 20, nextCursor: 'c1' }))
    // 服务端重叠页（防御性）：A21 与第一页重复，A22 是新的
    const overlap = queryPage({ matched: 25, offset: 19, count: 2, nextCursor: null })
    const merged = view.appendQueryPage(first, overlap)
    assert.equal(merged.stale, false)
    assert.equal(merged.added, 1)
    assert.equal(merged.view.hits.length, 21)
    assert.equal(merged.view.returned, 21)
    assert.equal(new Set(merged.view.hits.map((hit) => hit.address)).size, 21)
  })

  await test('appendQueryPage returns stale and keeps old hits when source revision changed', () => {
    const first = view.buildQueryResultView(page20of25)
    const changed = queryPage({ matched: 25, offset: 20, count: 5, nextCursor: null, revision: 'rev-2', digest: 'digest-2' })
    const merged = view.appendQueryPage(first, changed)
    assert.equal(merged.stale, true)
    assert.equal(merged.applied, false)
    assert.strictEqual(merged.view, first)
    assert.equal(merged.view.hits.length, 20)
    assert.equal(merged.view.hits[19].address, 'A21')
    assert.equal(merged.view.revision, 'rev-1')
  })

  await test('classifyQueryPageError only marks 409 + cursor codes as stale', () => {
    const stale = view.classifyQueryPageError(Object.assign(new Error('QUERY_CURSOR_STALE: 来源版本已变化'), { status: 409 }))
    assert.equal(stale.stale, true)
    assert.equal(stale.status, 409)
    const invalid = view.classifyQueryPageError(Object.assign(new Error('QUERY_CURSOR_INVALID: cursor 无法解析'), { status: 409 }))
    assert.equal(invalid.stale, true)
    const badSpec = view.classifyQueryPageError(Object.assign(new Error('QUERY_SPEC_INVALID: pageSize 必须为 1 至 100'), { status: 409 }))
    assert.equal(badSpec.stale, false)
    const serverError = view.classifyQueryPageError(Object.assign(new Error('QUERY_CURSOR_STALE: x'), { status: 500 }))
    assert.equal(serverError.stale, false)
    const plain = view.classifyQueryPageError(null)
    assert.equal(plain.stale, false)
    assert.equal(plain.message, '')
  })

  await test('loadMoreQuery posts workbookId + query + cursor and appends the page', async () => {
    const panel = makeChatPanel({})
    const message = { role: 'assistant', content: '', queryResult: view.buildQueryResultView(page20of25) }
    panel.messages = [message]
    queryPageCalls.length = 0
    queryPageError = null
    queryPageResponse = page5of25
    await panel.loadMoreQuery(message)
    assert.equal(queryPageCalls.length, 1)
    const payload = queryPageCalls[0]
    assert.equal(payload.workbookId, 1)
    assert.equal(payload.spec.cursor, 'cursor-1')
    assert.equal(payload.spec.where.op, 'equals')
    assert.equal(payload.spec.pageSize, 20)
    assert.equal(message.queryResult.hits.length, 25)
    assert.equal(message.queryResult.remaining, 0)
    assert.equal(message.queryResult.hasMore, false)
    assert.equal(message.queryLoading, false)
    assert.equal(message.queryLoadError, '')
  })

  await test('loadMoreQuery 409 cursor stale disables the button, shows the fixed notice and never merges', async () => {
    const panel = makeChatPanel({})
    const message = { role: 'assistant', content: '', queryResult: view.buildQueryResultView(page20of25) }
    panel.messages = [message]
    queryPageCalls.length = 0
    queryPageError = Object.assign(new Error('QUERY_CURSOR_STALE: 来源版本已变化，请从第一页重新查询'), { status: 409 })
    queryPageResponse = null
    await panel.loadMoreQuery(message)
    assert.equal(message.queryStale, true)
    assert.equal(message.queryLoadError, '查询来源或条件已变化，请重新提问')
    assert.equal(message.queryResult.hits.length, 20)
    assert.equal(message.queryResult.hasMore, true)
    assert.equal(message.queryLoading, false)
    const calls = queryPageCalls.length
    await panel.loadMoreQuery(message)
    assert.equal(queryPageCalls.length, calls, 'stale card must not send another request')
  })

  await test('loadMoreQuery stale revision page (HTTP 200) is rejected without merging', async () => {
    const panel = makeChatPanel({})
    const message = { role: 'assistant', content: '', queryResult: view.buildQueryResultView(page20of25) }
    panel.messages = [message]
    queryPageCalls.length = 0
    queryPageError = null
    queryPageResponse = queryPage({ matched: 25, offset: 20, count: 5, nextCursor: null, revision: 'rev-2' })
    await panel.loadMoreQuery(message)
    assert.equal(message.queryStale, true)
    assert.equal(message.queryLoadError, '查询来源或条件已变化，请重新提问')
    assert.equal(message.queryResult.hits.length, 20)
    assert.equal(message.queryResult.hasMore, true)
  })

  await test('loadMoreQuery 409 invalid spec shows explicit error, keeps data and button', async () => {
    const panel = makeChatPanel({})
    const message = { role: 'assistant', content: '', queryResult: view.buildQueryResultView(page20of25) }
    panel.messages = [message]
    queryPageCalls.length = 0
    queryPageError = Object.assign(new Error('QUERY_SPEC_INVALID: pageSize 必须为 1 至 100'), { status: 409 })
    queryPageResponse = null
    await panel.loadMoreQuery(message)
    assert.notEqual(message.queryStale, true)
    assert.equal(message.queryLoadError, '加载更多失败：QUERY_SPEC_INVALID: pageSize 必须为 1 至 100')
    assert.equal(message.queryResult.hits.length, 20)
    assert.equal(message.queryResult.hasMore, true, 'invalid spec must not hide the retry entry')
    assert.equal(message.queryLoading, false)
  })

  await test('loadMoreQuery blocks concurrent clicks with a loading state', async () => {
    const panel = makeChatPanel({})
    const message = { role: 'assistant', content: '', queryResult: view.buildQueryResultView(page20of25) }
    panel.messages = [message]
    queryPageCalls.length = 0
    queryPageError = null
    let release
    queryPageResponse = new Promise((resolve) => { release = resolve })
    const first = panel.loadMoreQuery(message)
    await panel.loadMoreQuery(message)
    assert.equal(queryPageCalls.length, 1, 'second click while loading must be ignored')
    assert.equal(message.queryLoading, true)
    release(page5of25)
    await first
    assert.equal(message.queryResult.hits.length, 25)
    assert.equal(message.queryLoading, false)
  })

  await test('no nextCursor / legacy structure never shows the load-more entry', async () => {
    const noCursor = view.buildQueryResultView({ status: 'COMPLETE', complete: true, totals: { matched: 3 }, source: { revision: 'r1' }, hits: [] })
    assert.equal(noCursor.hasMore, false)
    assert.equal(noCursor.nextCursor, '')
    assert.equal(noCursor.remaining, 3, 'remaining reflects matched while cursor is absent')
    const legacy = view.buildQueryResultView({ status: 'COMPLETE', complete: true, totals: { matched: 2, returned: 2 }, source: { revision: 'r1' }, hits: [{ address: 'A2' }] })
    assert.equal(legacy.hasMore, false)
    assert.equal(legacy.pages.nextCursor, '')
    assert.equal(view.buildQueryResultView(undefined), null)
    const panel = makeChatPanel({})
    const plainMessage = { role: 'assistant', content: '旧响应' }
    queryPageCalls.length = 0
    await panel.loadMoreQuery(plainMessage)
    assert.equal(queryPageCalls.length, 0, 'legacy message must not trigger the query API')
    const chatSource = read('components/AiChatPanel.vue')
    assert.ok(chatSource.includes('加载更多（剩余 {{ msg.queryResult.remaining }} 条）'), 'button label must show remaining count')
    assert.ok(chatSource.includes('msg.queryResult.complete && msg.queryResult.hasMore'), 'button only when complete && hasMore')
    assert.ok(chatSource.includes('loadMoreQuery(msg)'), 'button must call loadMoreQuery')
    assert.ok(chatSource.includes('msg.queryLoading'), 'button must render loading state')
    assert.ok(chatSource.includes('appendQueryPage'), 'panel must merge via the shared pure helper')
    const apiSource = fs.readFileSync(path.join(root, 'src/api/ai/chat.js'), 'utf8')
    assert.ok(apiSource.includes("'/ai/chat/query'"), 'API must POST /ai/chat/query')
    assert.ok(apiSource.includes('export async function queryChatPage'), 'queryChatPage must be exported')
  })

  // ---------------- D. AgentTaskPanel query_rows 展示 ----------------
  const taskPanel = loadComponent('components/AgentTaskPanel.vue', {
    '@/api/ai/agent': {},
    '@/api/ai/dataset': {},
    '../change-capture': { createOperationId: () => 'stable-request' },
    './ReadDisplayResult.vue': {},
    '../controlled-write-executor': { classifyAiActions: () => 'controlled-values', submitControlledCall: () => {}, createOrResolveControlledRun: async () => ({}), resolveControlledCreation: async () => ({}) },
    '../agent-query-view': view
  })

  function makeTaskPanel(run) {
    const instance = Object.assign(taskPanel.data(), { run, workspace: {} })
    for (const [name, fn] of Object.entries(taskPanel.methods)) instance[name] = fn.bind(instance)
    return instance
  }

  await test('terminal task timeline distinguishes unclaimed writes from unknown outcomes without changing the plan', () => {
    const steps = [{ status: 'SUCCEEDED' }, { status: 'RUNNING' }, { status: 'PENDING' }]
    const panel = makeTaskPanel({
      runId: 'run', status: 'FAILED', stepIndex: 1, plan: { steps },
      call: { status: 'CANCELLED', resolution: 'never-claimed' }
    })
    const labels = () => taskPanel.computed.displaySteps.call(panel).map(step => panel.label(step.status))
    for (const status of ['FAILED', 'CANCELLED']) {
      panel.run.status = status
      assert.deepEqual(labels(), ['已验证', '未执行', '未执行'])
      assert.equal(taskPanel.computed.activeRun.call(panel), false)
    }
    panel.run.call = { status: 'UNKNOWN' }
    assert.deepEqual(labels(), ['已验证', '结果未确认', '未执行'])
    assert.deepEqual(steps.map(step => step.status), ['SUCCEEDED', 'RUNNING', 'PENDING'])
    for (const status of ['EXECUTING', 'CANCELLING', 'PAUSED']) {
      panel.run.status = status
      assert.strictEqual(taskPanel.computed.displaySteps.call(panel), steps)
      assert.equal(taskPanel.computed.activeRun.call(panel), true)
    }
  })

  await test('queryRowsResults shows bounded hits for query_rows steps only', () => {
    const hits = Array.from({ length: 7 }, (_, i) => ({ sheetName: 'S', address: 'A' + (i + 2), matchedValue: 'v' + i, values: {} }))
    const panel = makeTaskPanel({
      plan: {
        steps: [
          { stepId: 'Q', tool: 'query_rows', status: 'SUCCEEDED', objective: '查编号' },
          { stepId: 'W', tool: 'apply_actions', status: 'SUCCEEDED', objective: '写 H11' }
        ]
      },
      outputs: {
        Q: { dataSummary: { status: 'COMPLETE', complete: true, totals: { matched: 7 }, source: { revision: 'rev-1' }, hits } }
      }
    })
    const results = taskPanel.computed.queryRowsResults.call(panel)
    assert.equal(results.length, 1)
    assert.equal(results[0].stepId, 'Q')
    assert.equal(results[0].matched, 7)
    assert.equal(results[0].hits.length, 5)
    assert.equal(results[0].truncated, true)
    assert.equal(results[0].hits[0].address, 'A2')
  })

  await test('queryRowsResults exposes incomplete reason without inventing hits', () => {
    const panel = makeTaskPanel({
      plan: { steps: [{ stepId: 'Q', tool: 'query_rows', status: 'SUCCEEDED', objective: '查编号' }] },
      outputs: { Q: { dataSummary: { status: 'INCOMPLETE', complete: false, reason: 'SOURCE_TRUNCATED', totals: { matched: 0 }, hits: [] } } }
    })
    const results = taskPanel.computed.queryRowsResults.call(panel)
    assert.equal(results.length, 1)
    assert.equal(results[0].complete, false)
    assert.equal(results[0].reason, 'SOURCE_TRUNCATED')
    assert.equal(results[0].hits.length, 0)
    const missing = makeTaskPanel({ plan: { steps: [] }, outputs: {} })
    assert.deepEqual(taskPanel.computed.queryRowsResults.call(missing), [])
    const taskSource = read('components/AgentTaskPanel.vue')
    assert.ok(taskSource.includes('queryRowsResults'), 'template must render query_rows results')
    assert.ok(taskSource.includes('buildQueryRowsView'), 'query_rows view must use the shared helper')
  })

  console.log(JSON.stringify({ passed, failures: 0, realBrowser: false }))
})().catch(e => { console.error(e); process.exitCode = 1 })
