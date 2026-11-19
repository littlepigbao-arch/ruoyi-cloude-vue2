// ParseWarnings 聚合逻辑回归（TASK-CMP-UX-IMPORT-02 §4.3）。
// 真实执行当前 SFC 的 computed/methods；覆盖聚合键、严重度分流、字符串/对象告警兼容。
'use strict'
const path = require('path')
const fs = require('fs')
const assert = require('assert')

const ROOT = path.resolve(__dirname, '../..')
const SFC = fs.readFileSync(path.resolve(ROOT, 'src/views/cmp/components/ParseWarnings.vue'), 'utf8')

let passed = 0
let failures = 0
function test (name, fn) {
  try { fn(); passed++; console.log('PASS ' + name) }
  catch (e) { failures++; console.error('FAIL ' + name + ': ' + e.message) }
}

function loadOptions () {
  const src = SFC.slice(SFC.indexOf('<script>') + 8, SFC.lastIndexOf('</script>'))
  const code = src.replace('export default {', 'module.exports = {')
  const m = { exports: null }
  new Function('module', 'exports', code)(m, m.exports)
  return m.exports
}
const opts = loadOptions()

function make (props) {
  const inst = Object.assign({}, opts.data(), opts.methods)
  Object.keys(props || {}).forEach(function (k) { inst[k] = props[k] })
  Object.keys(opts.computed || {}).forEach(function (n) {
    Object.defineProperty(inst, n, { configurable: true, get: function () { return opts.computed[n].call(inst) } })
  })
  return inst
}

test('string (section) and object (document) warnings both render', function () {
  const w = make({
    warnings: [{ code: 'DUPLICATE_HEADING', message: '标题重复', page: 3, sectionId: 'S1' }],
    sectionWarnings: { S2: ['该章节表格识别待确认'] }
  })
  assert.strictEqual(w.total, 2)
  const msgs = w.normalized.map(function (x) { return x.message })
  assert.ok(msgs.indexOf('该章节表格识别待确认') >= 0, '字符串型告警必须保留原文')
  assert.ok(msgs.indexOf('标题重复') >= 0)
  // 字符串型不得出现 undefined
  w.normalized.forEach(function (x) {
    assert.ok(x.message != null && String(x.message).indexOf('undefined') < 0, '不得显示 undefined')
  })
})

test('aggregates by code+sectionId+page+message with counts', function () {
  const w = make({
    warnings: [
      { code: 'DUPLICATE_HEADING', message: '重复', page: 3, sectionId: 'S1' },
      { code: 'DUPLICATE_HEADING', message: '重复', page: 3, sectionId: 'S1' },
      { code: 'DUPLICATE_HEADING', message: '重复', page: 4, sectionId: 'S1' }
    ]
  })
  const rows = w.groupedRows
  assert.strictEqual(rows.length, 2, '同键聚合、不同页分开')
  const first = rows.filter(function (r) { return r.page === 3 })[0]
  assert.strictEqual(first.count, 2)
  assert.strictEqual(w.total, 3, '总数保留真实条数')
})

test('critical codes never collapse into the ordinary detail list', function () {
  const w = make({
    warnings: [
      { code: 'RESULT_INTEGRITY', message: '资产哈希不符', page: 2 },
      { code: 'TABLE_REVIEW_REQUIRED', message: '表格待确认', page: 5 }
    ]
  })
  assert.strictEqual(w.criticalList.length, 1, '完整性错误必须单列')
  assert.strictEqual(w.criticalList[0].code, 'RESULT_INTEGRITY')
  assert.strictEqual(w.normalRows.length, 1, '普通提示才进折叠明细')
})

test('unknown codes are preserved, not dropped', function () {
  const w = make({ warnings: [{ code: 'BRAND_NEW_CODE', message: '未识别' }] })
  assert.strictEqual(w.total, 1)
  assert.strictEqual(w.groupedRows[0].code, 'BRAND_NEW_CODE')
  assert.ok(w.codeOptions.indexOf('BRAND_NEW_CODE') >= 0)
})

test('code filter and scope filter narrow the list', function () {
  const w = make({
    warnings: [
      { code: 'TABLE_REVIEW_REQUIRED', message: 'a', page: 1 },
      { code: 'AMBIGUOUS_IMAGE', message: 'b', page: 2 }
    ],
    sectionWarnings: { S1: ['章节备注'] }
  })
  w.codeFilter = 'AMBIGUOUS_IMAGE'
  assert.strictEqual(w.groupedRows.length, 1)
  w.codeFilter = ''
  w.scope = 'doc'
  assert.ok(w.groupedRows.every(function (r) { return !r.sectionId }), '文档级只显示无章节的条目')
  w.scope = 'section'
  assert.ok(w.groupedRows.every(function (r) { return !!r.sectionId }), '章节级只显示有章节的条目')
})

test('detail region is height-limited and keyboard reachable', function () {
  assert.ok(/max-height:\s*240px/.test(SFC), '明细区必须限高 240px')
  assert.ok(/overflow-y:\s*auto/.test(SFC), '明细区必须可滚动')
  assert.ok(/tabindex="0"/.test(SFC), '明细区必须可键盘聚焦')
})

test('empty warnings render without error', function () {
  const w = make({ warnings: [] })
  assert.strictEqual(w.total, 0)
  assert.deepStrictEqual(w.groupedRows, [])
  assert.strictEqual(w.summaryText, '')
})

test('null/odd payloads never throw', function () {
  const w = make({ warnings: [null, 42, { code: 'X' }] })
  assert.ok(w.total >= 1)
  w.normalized.forEach(function (x) { assert.ok(x.message != null) })
})

console.log('---')
console.log('passed=' + passed + ' failures=' + failures)
process.exit(failures === 0 ? 0 : 1)
