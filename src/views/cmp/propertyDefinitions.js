// CMP 属性定义 —— 演示绑定清单（契约 §9：现有属性清单未接入业务库，
// B 交付先提供只读示例定义并标注"演示绑定"；正式 propertyId/businessObjectId
// 由用户提供后替换本文件）。
'use strict'

const DEMO_BINDING = true

const propertyDefinitions = [
  {
    propertyId: 'PROP-TITLE',
    businessObjectId: 'BO-DEMO-001',
    label: '文档标题（演示）',
    remark: '取章节正文的文本块装配'
  },
  {
    propertyId: 'PROP-SUMMARY-TABLE',
    businessObjectId: 'BO-DEMO-001',
    label: '摘要表格（演示）',
    remark: '取选中章节内的表格块装配'
  },
  {
    propertyId: 'PROP-FIGURES',
    businessObjectId: 'BO-DEMO-002',
    label: '插图清单（演示）',
    remark: '取选中章节内的图片块装配'
  }
]

module.exports = {
  DEMO_BINDING: DEMO_BINDING,
  propertyDefinitions: propertyDefinitions
}
