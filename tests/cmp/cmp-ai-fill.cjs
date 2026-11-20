// TASK-CMP-AI-FILL-05 T4：AI 填充前端纯逻辑回归（Node，无网络）。
//
// 覆盖面：
//   1) 请求负载只含目录版本/结果身份/人工草稿（不上传两棵树与业务原文）
//   2) 响应校验：缺 entries / 条目数与目录不一致 → 不可用（不猜测）
//   3) 分组：按目录顺序；四态映射；原因码分层文案
//   4) 汇总：四态互斥计数，AI 草稿与正式保存分别统计
//   5) 筛选：仅待人工时省略空分组
//   6) 套用：只套 AI_FILLED 且来源非空；保存/人工草稿/待人工不套用
//   7) 身份键：文档或结果身份任一变化即不同键（迟到响应守卫的依据）
'use strict'

const assert = require('assert')
const aiFill = require('../../src/api/cmp/aiFill.js')

let failures = 0
const results = []

function test (name, fn) {
  try {
    fn()
    results.push({ name: name, ok: true })
  } catch (e) {
    failures++
    results.push({ name: name, ok: false, error: e.message })
  }
}

const CATALOG = {
  catalogVersion: 'cmp-requirements-v1',
  itemCount: 4,
  groups: [
    {
      groupId: 'CMP-G01',
      sourceCode: 'A.1',
      labelZh: 'A.1 概述',
      items: [
        { propertyId: 'CMP-REQ-0001', labelZh: '目的和范围', sourceMarked: false },
        { propertyId: 'CMP-REQ-0002', labelZh: '工作包内容', sourceMarked: true }
      ]
    },
    {
      groupId: 'CMP-G02',
      sourceCode: 'A.2',
      labelZh: 'A.2 构型管理组织',
      items: [
        { propertyId: 'CMP-REQ-0005', labelZh: '组织体系', sourceMarked: false }
      ]
    },
    {
      groupId: 'CMP-G03',
      sourceCode: 'A.3',
      labelZh: 'A.3 环境',
      items: [
        { propertyId: 'CMP-REQ-0006', labelZh: '工具', sourceMarked: false }
      ]
    }
  ]
}

const PREVIEW = {
  requestId: 'af-1',
  catalogVersion: 'cmp-requirements-v1',
  resultIdentity: { jobId: 'pj-1', attemptNo: 1, manifestSha256: 'sha-1' },
  entries: [
    {
      propertyId: 'CMP-REQ-0001', state: 'AI_FILLED',
      sectionIds: ['S002'], sectionNumbers: ['1.1'], sectionPages: [4],
      reasonCode: 'CLEAR_TITLE_MATCH', reasonLayer: 'AI_INFERENCE'
    },
    {
      propertyId: 'CMP-REQ-0002', state: 'MANUAL_REQUIRED',
      sectionIds: [], reasonCode: 'NO_TITLE_MATCH', reasonLayer: 'AI_INFERENCE',
      reasonDetail: ''
    },
    {
      propertyId: 'CMP-REQ-0005', state: 'SAVED',
      sectionIds: ['S006'], sectionNumbers: ['2.1'], sectionPages: [8],
      reasonLayer: 'CMP_VERIFIED'
    },
    {
      propertyId: 'CMP-REQ-0006', state: 'MANUAL_REQUIRED',
      sectionIds: [], reasonCode: 'CONTENT_CONFLICT', reasonLayer: 'CMP_VERIFIED',
      reasonDetail: 'block B1 MULTI_CLAIM'
    }
  ],
  summary: { AI_FILLED: 1, MANUAL_REQUIRED: 2, SAVED: 1, MANUAL_DRAFT: 0, total: 4 }
}

// ---------------------------------------------------------------- 1) 请求负载

test('请求负载只含三个协议字段，不含两棵树与正文', function () {
  const payload = aiFill.buildPreviewPayload({
    catalogVersion: 'cmp-requirements-v1',
    resultIdentity: { jobId: 'pj-1', attemptNo: 1, manifestSha256: 'sha-1', cmpJobId: 'cmpj-1' },
    manualDrafts: { 'CMP-REQ-0001': ['S002'] }
  })
  assert.deepStrictEqual(Object.keys(payload).sort(),
    ['catalogVersion', 'manualDrafts', 'resultIdentity'])
  assert.strictEqual(payload.resultIdentity.jobId, 'pj-1')
  assert.deepStrictEqual(payload.manualDrafts, { 'CMP-REQ-0001': ['S002'] })
  const text = JSON.stringify(payload)
  assert.ok(text.indexOf('sourceTree') < 0, '不得携带 sourceTree')
  assert.ok(text.indexOf('formalTree') < 0, '不得携带 formalTree')
  assert.ok(text.indexOf('text') < 0, '不得携带正文')
})

test('请求负载忽略空草稿与空身份字段', function () {
  const payload = aiFill.buildPreviewPayload({
    catalogVersion: 'v1',
    resultIdentity: null,
    manualDrafts: { A: [], B: ['S1'], C: null }
  })
  assert.deepStrictEqual(payload.manualDrafts, { B: ['S1'] })
  assert.strictEqual(payload.resultIdentity, undefined)
})

// ---------------------------------------------------------------- 2) 响应校验

test('缺 entries → 不可用', function () {
  assert.strictEqual(aiFill.validatePreviewResponse({}, 4).ok, false)
  assert.strictEqual(aiFill.validatePreviewResponse(null, 4).ok, false)
})

test('条目数与目录不一致 → 不可用', function () {
  const r = aiFill.validatePreviewResponse(PREVIEW, 54)
  assert.strictEqual(r.ok, false)
  assert.ok(r.reason.indexOf('54') >= 0)
})

test('条目数与目录一致 → 可用', function () {
  assert.strictEqual(aiFill.validatePreviewResponse(PREVIEW, 4).ok, true)
})

// ---------------------------------------------------------------- 3) 分组

test('按目录顺序分组并附带四态元信息', function () {
  const groups = aiFill.groupPreview(CATALOG, PREVIEW)
  assert.deepStrictEqual(groups.map(g => g.groupId), ['CMP-G01', 'CMP-G02', 'CMP-G03'])
  const flat = groups.reduce((a, g) => a.concat(g.items), [])
  assert.deepStrictEqual(flat.map(i => i.propertyId),
    ['CMP-REQ-0001', 'CMP-REQ-0002', 'CMP-REQ-0005', 'CMP-REQ-0006'])
  assert.strictEqual(flat[0].stateMeta.label, 'AI 已填充')
  assert.strictEqual(flat[1].stateMeta.label, '待人工配对')
  assert.strictEqual(flat[2].stateMeta.label, '已有保存')
})

test('来源回查字段与原因文案分层', function () {
  const groups = aiFill.groupPreview(CATALOG, PREVIEW)
  const flat = groups.reduce((a, g) => a.concat(g.items), [])
  const filled = flat[0]
  assert.deepStrictEqual(filled.sectionIds, ['S002'])
  assert.deepStrictEqual(filled.sectionPages, [4])
  assert.strictEqual(filled.reasonLabel, '标题明确匹配')
  const conflict = flat[3]
  assert.strictEqual(conflict.reasonLabel, '内容已被占用')
  assert.strictEqual(conflict.reasonLayer, 'CMP_VERIFIED')
})

// ---------------------------------------------------------------- 4) 汇总

test('四态互斥汇总，AI 草稿与已保存分别计数', function () {
  const counts = aiFill.summarize(aiFill.groupPreview(CATALOG, PREVIEW))
  assert.deepStrictEqual(counts, { SAVED: 1, MANUAL_DRAFT: 0, AI_FILLED: 1, MANUAL_REQUIRED: 2, total: 4 })
})

// ---------------------------------------------------------------- 5) 筛选

test('仅待人工：只保留 MANUAL_REQUIRED，空分组省略', function () {
  const groups = aiFill.groupPreview(CATALOG, PREVIEW)
  const manual = aiFill.filterGroups(groups, 'manual')
  assert.deepStrictEqual(manual.map(g => g.groupId), ['CMP-G01', 'CMP-G03'])
  assert.deepStrictEqual(manual[0].items.map(i => i.propertyId), ['CMP-REQ-0002'])
  assert.deepStrictEqual(manual[1].items.map(i => i.propertyId), ['CMP-REQ-0006'])
})

test('全部模式原样返回', function () {
  const groups = aiFill.groupPreview(CATALOG, PREVIEW)
  assert.strictEqual(aiFill.filterGroups(groups, 'all').length, 3)
})

// ---------------------------------------------------------------- 6) 套用

test('只套用 AI_FILLED 且来源非空的条目', function () {
  const drafts = aiFill.draftsFromPreview(PREVIEW)
  assert.deepStrictEqual(Object.keys(drafts), ['CMP-REQ-0001'])
  assert.deepStrictEqual(drafts['CMP-REQ-0001'], ['S002'])
})

test('已有保存/人工草稿/待人工一律不套用（不覆盖正式值与人工编辑）', function () {
  const p = {
    entries: [
      { propertyId: 'A', state: 'SAVED', sectionIds: ['S1'] },
      { propertyId: 'B', state: 'MANUAL_DRAFT', sectionIds: ['S2'] },
      { propertyId: 'C', state: 'MANUAL_REQUIRED', sectionIds: ['S3'] },
      { propertyId: 'D', state: 'AI_FILLED', sectionIds: [] }
    ]
  }
  assert.deepStrictEqual(aiFill.draftsFromPreview(p), {})
  assert.strictEqual(aiFill.isApplicable({ state: 'AI_FILLED', sectionIds: [] }), false)
  assert.strictEqual(aiFill.isApplicable({ state: 'SAVED', sectionIds: ['S1'] }), false)
  assert.strictEqual(aiFill.isApplicable({ state: 'AI_FILLED', sectionIds: ['S1'] }), true)
})

// ---------------------------------------------------------------- 7) 身份键

test('身份键：文档或结果身份任一变化即不同（迟到响应守卫）', function () {
  const id = { jobId: 'pj-1', attemptNo: 1, manifestSha256: 'sha-1' }
  const k1 = aiFill.identityKey('doc-a', id)
  assert.strictEqual(k1, aiFill.identityKey('doc-a', { jobId: 'pj-1', attemptNo: 1, manifestSha256: 'sha-1' }))
  assert.notStrictEqual(k1, aiFill.identityKey('doc-b', id), '切文档必须换键')
  assert.notStrictEqual(k1, aiFill.identityKey('doc-a', { jobId: 'pj-2', attemptNo: 1, manifestSha256: 'sha-1' }))
  assert.notStrictEqual(k1, aiFill.identityKey('doc-a', { jobId: 'pj-1', attemptNo: 2, manifestSha256: 'sha-1' }))
  assert.notStrictEqual(k1, aiFill.identityKey('doc-a', { jobId: 'pj-1', attemptNo: 1, manifestSha256: 'sha-2' }))
  assert.strictEqual(aiFill.identityKey('doc-a', null), '')
})


test('目录形态：groups 不含 items、条目在顶层 items[] → 仍能正确分组', function () {
  // 生产目录接口（GET /v1/requirement-catalog）的 groups[] 只有分组元信息，
  // 条目在顶层 items[]（按 groupId 关联）。此处按该形态回归。
  const draftCatalog = {
    catalogVersion: 'cmp-requirements-v1',
    groupCount: 1,
    itemCount: 2,
    groups: [{ groupId: 'CMP-G01', sourceCode: 'A.1', labelZh: 'A.1 概述', sortOrder: 1 }],
    items: [
      { propertyId: 'CMP-REQ-0002', groupId: 'CMP-G01', sortOrder: 2, labelZh: '第二条' },
      { propertyId: 'CMP-REQ-0001', groupId: 'CMP-G01', sortOrder: 1, labelZh: '第一条' }
    ]
  }
  const preview = { entries: [
    { propertyId: 'CMP-REQ-0001', state: 'AI_FILLED', sectionIds: ['S1'] },
    { propertyId: 'CMP-REQ-0002', state: 'MANUAL_REQUIRED', sectionIds: [], reasonCode: 'NO_TITLE_MATCH' }
  ] }
  const groups = aiFill.groupPreview(draftCatalog, preview)
  assert.deepStrictEqual(groups.map(g => g.groupId), ['CMP-G01'])
  assert.deepStrictEqual(groups[0].items.map(i => i.propertyId),
    ['CMP-REQ-0001', 'CMP-REQ-0002'], '须按 sortOrder 排序且条目不为空')
  const counts = aiFill.summarize(groups)
  assert.deepStrictEqual(counts, { SAVED: 0, MANUAL_DRAFT: 0, AI_FILLED: 1, MANUAL_REQUIRED: 1, total: 2 })
})

// ---------------------------------------------------------------- 输出

const failed = results.filter(r => !r.ok)
results.forEach(r => console.log((r.ok ? 'PASS' : 'FAIL') + ' ' + r.name + (r.ok ? '' : ' :: ' + r.error)))
console.log('---')
console.log(results.length + ' tests, ' + failed.length + ' failures')
if (failures > 0) {
  process.exitCode = 1
}
