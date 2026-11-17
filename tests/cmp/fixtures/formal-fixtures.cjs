// 正式目录/概览夹具（TASK-CMP-ITEMS-01，契约 CONTRACT.md §1 形状）：
// 9 组、54 项、分组条目数 [4,1,3,15,18,4,3,0,6]、13 星、ID CMP-REQ-0001..0054。
// 纯数据模块，供 requirements/payload 逻辑回归测试共用。
'use strict'

const GROUP_COUNTS = [4, 1, 3, 15, 18, 4, 3, 0, 6]
const GROUP_META = [
  ['CMP-G01', 'A.1', '概述'],
  ['CMP-G02', 'A.2', '构型管理组织'],
  ['CMP-G03', 'A.3', '软件构型管理环境'],
  ['CMP-G04', 'A.4', '构型标识'],
  ['CMP-G05', 'A.5', 'Configuration Control'],
  ['CMP-G06', 'A.5', '构型纪实 Configuration Status Accounting'],
  ['CMP-G07', 'A.6', 'Configuration Audit'],
  ['CMP-G08', 'A.7', '软件构型管理生命周期数据'],
  ['CMP-G09', 'A.8', '次级供应商构型管理']
]

function pad4 (n) {
  let s = String(n)
  while (s.length < 4) s = '0' + s
  return s
}

// 54 个目录条目（与组顺序一致），前 13 项带原表星号（契约 §1.1：星号共 13 处）。
function buildItems () {
  const items = []
  let seq = 0
  GROUP_COUNTS.forEach(function (count, gi) {
    const groupId = GROUP_META[gi][0]
    const sourceCode = GROUP_META[gi][1]
    const groupLabel = GROUP_META[gi][2]
    for (let i = 0; i < count; i++) {
      seq += 1
      const propertyId = 'CMP-REQ-' + pad4(seq)
      const sourceMarked = seq <= 13
      items.push({
        propertyId: propertyId,
        groupId: groupId,
        sortOrder: seq,
        labelZh: groupLabel + ' 条目 ' + seq,
        labelEn: 'Requirement ' + seq + ' (' + sourceCode + ')',
        sourceMarked: sourceMarked,
        sourceRecordNos: sourceMarked ? [String(seq)] : []
      })
    }
  })
  return items
}

function buildCatalog () {
  const items = buildItems()
  return {
    catalogVersion: 'cmp-requirements-v1',
    source: {
      file: 'requirement-items-v1.json',
      format: 'json',
      sha256: '02388c72aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaee9fb',
      recordNumbering: 'CMP-REQ-%04d'
    },
    groupCount: 9,
    itemCount: 54,
    sourceMarkedCount: 13,
    groups: GROUP_META.map(function (meta, i) {
      return {
        groupId: meta[0],
        sourceCode: meta[1],
        labelZh: meta[2],
        labelEn: 'Group ' + meta[0],
        itemCount: GROUP_COUNTS[i]
      }
    }),
    items: items
  }
}

/**
 * 构造文档概览。stateMap: { propertyId: 'EMPTY'|'SAVED'|'SOURCE_VERSION_STALE' }。
 * SAVED/STALE 的条目带 latestValueId（历史行存在）；仅 SAVED 计入进度。
 */
function buildOverview (stateMap) {
  const map = stateMap || {}
  const items = buildItems()
  const groups = GROUP_META.map(function (meta, gi) {
    const groupId = meta[0]
    const list = items.filter(function (it) { return it.groupId === groupId }).map(function (it) {
      const state = map[it.propertyId] || 'EMPTY'
      const extra = { state: state }
      if (state !== 'EMPTY') {
        extra.latestValueId = 'val-' + it.propertyId
        extra.versionNo = 1
        extra.updatedAt = '2026-11-17T00:00:00Z'
      }
      if (state === 'SAVED') extra.schemaVersion = 'cmp-property-value-2'
      return Object.assign({}, it, extra)
    })
    return {
      groupId: groupId,
      sourceCode: meta[1],
      labelZh: meta[2],
      labelEn: 'Group ' + groupId,
      itemCount: GROUP_COUNTS[gi],
      items: list
    }
  })
  const savedCount = items.filter(function (it) { return map[it.propertyId] === 'SAVED' }).length
  return {
    documentId: 'doc-formal-1',
    businessObjectId: 'doc-formal-1',
    catalogVersion: 'cmp-requirements-v1',
    resultIdentity: {
      jobId: 'pj-formal-1',
      attemptNo: 1,
      manifestSha256: 'aaaa' + '0'.repeat(60),
      cmpJobId: 'cmpj-formal-1'
    },
    groups: groups,
    savedCount: savedCount,
    totalCount: 54
  }
}

module.exports = {
  GROUP_COUNTS: GROUP_COUNTS,
  GROUP_META: GROUP_META,
  buildItems: buildItems,
  buildCatalog: buildCatalog,
  buildOverview: buildOverview
}
