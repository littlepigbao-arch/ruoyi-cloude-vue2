'use strict'

const assert = require('assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const babel = require('@babel/core')
const commonjs = require('@babel/plugin-transform-modules-commonjs')
const Vue = require('vue')
const compiler = require('vue-template-compiler')

const componentDir = path.join(__dirname, '../../src/views/application/agentReport/components')
const viewport = { clientWidth: 800, clientHeight: 500 }

function loadComponent(file) {
  const { script, template } = compiler.parseComponent(fs.readFileSync(path.join(componentDir, file), 'utf8'))
  const { code } = babel.transformSync(script.content, { configFile: false, babelrc: false, plugins: [commonjs] })
  const module = { exports: {} }
  vm.runInNewContext(code, {
    module,
    exports: module.exports,
    require: name => name === '../change-capture' ? { createOperationId: () => 'test-client' } : {},
    document: { documentElement: viewport },
    sessionStorage: {}
  })
  return Object.assign(module.exports.default, compiler.compileToFunctions(template.content))
}

function findClass(node, name) {
  if (node.data && (node.data.staticClass || '').split(' ').includes(name)) return node
  for (const child of node.children || []) {
    const match = findClass(child, name)
    if (match) return match
  }
}

function showDirective(node) {
  return node.data.directives.find(directive => directive.name === 'show').value
}

const task = new Vue({
  ...loadComponent('AgentTaskPanel.vue'),
  propsData: { embeddedMode: true, viewMode: 'chat', workbookId: '9', workspace: { lock() {} } }
})
Object.assign(task, { enabled: true, resultWritesEnabled: true, controlledWritesEnabled: true })
let tree = task._render()
assert.strictEqual(showDirective(tree), true)
assert.ok(findClass(tree, 'agent-controls__overwrite'))
assert.ok(findClass(tree, 'agent-controls'))
task.toggleToolTab('artifacts')
tree = task._render()
assert.strictEqual(showDirective(findClass(tree, 'harness-tool-group')), true)
assert.ok(findClass(tree, 'result-selection'))
task.setAgentMode(true)
assert.strictEqual(findClass(task._render(), 'result-selection'), undefined)
task.controlledWritesEnabled = false
task.setAgentMode(false)
assert.strictEqual(task.useAgent, false)
task.setAgentMode(true)
assert.strictEqual(task.useAgent, false)
console.log('PASS chat workbench visibility, result write-back guard and capability-aware mode switch')

task.run = { runId: 'planned', kind: 'PLAN_AGENT', status: 'CANCELLED' }
assert.strictEqual(findClass(task._render(), 'harness-run-card'), undefined)
task.syncRequired = true
assert.ok(findClass(task._render(), 'harness-run-card'))
task.syncRequired = false
task.run = { runId: 'single-turn', kind: 'CONTROLLED_WRITE', status: 'COMPLETED' }
assert.ok(findClass(task._render(), 'harness-run-card'))
task.run = { runId: 'planned', kind: 'PLAN_AGENT', status: 'CANCELLED' }
const taskMode = new Vue({
  ...loadComponent('AgentTaskPanel.vue'),
  propsData: { embeddedMode: true, viewMode: 'task', workbookId: '9', workspace: {} }
})
Object.assign(taskMode, { enabled: true, controlledWritesEnabled: true, run: task.run })
assert.ok(findClass(taskMode._render(), 'harness-run-card'))
assert.ok(findClass(taskMode._render(), 'batch-plan-entry'))
assert.strictEqual(findClass(task._render(), 'batch-plan-entry'), undefined)
console.log('PASS planned task history stays in task mode and unresolved write protection stays visible')

const chat = new Vue({ ...loadComponent('AiChatPanel.vue'), propsData: { agentWorkspace: {} } })
const modeCalls = []
chat.$refs.agent = { setAgentMode: value => modeCalls.push(value) }
chat.agentMode = true
chat.switchMode(false)
chat.agentMode = false
chat.switchMode(true)
chat.agentMode = true
chat.agentBusy = true
chat.switchMode(false)
assert.deepStrictEqual(modeCalls, [false])
chat.docked = false
chat.$refs.panel = { offsetWidth: 440, offsetHeight: 476 }
chat.keepFloatingInViewport({ x: 1000, y: 1000 })
assert.strictEqual(chat.panelPos.x, 360)
assert.strictEqual(chat.panelPos.y, 24)
viewport.clientWidth = 420
viewport.clientHeight = 450
chat.$refs.panel = { offsetWidth: 396, offsetHeight: 426 }
chat.onViewportResize()
assert.strictEqual(chat.panelPos.x, 24)
assert.strictEqual(chat.panelPos.y, 24)
chat.keepFloatingInViewport({ x: -30, y: -50 })
assert.strictEqual(chat.panelPos.x, 0)
assert.strictEqual(chat.panelPos.y, 0)
console.log('PASS chat mode respects busy state and floating panel stays inside the viewport')

const documents = new Vue({
  ...loadComponent('DocumentList.vue'),
  propsData: { documents: [{ workbookId: 9, name: '预算' }], activeId: '9' }
})
const row = findClass(documents._render(), 'doc-item__main')
assert.strictEqual(row.tag, 'button')
assert.strictEqual(row.data.attrs['aria-current'], 'true')
let selected = 0
documents.$on('select', () => { selected++ })
row.data.on.click({ stopPropagation() {} })
assert.strictEqual(selected, 1)
console.log('PASS document opens as a native button and recognizes equivalent ID types')

;(async () => {
  task.workspace.prepare = () => { throw new Error('unexpected creation preflight') }
  task.controlledWritesEnabled = true
  await assert.rejects(task.start('新任务'), /请切换到任务模式后提交任务/)
  await task.openBatchProposalEntry()
  assert.strictEqual(task.batchEntryOpen, false)
  task.batchProposal = { sheets: [] }
  await task.confirmBatchPlan()
  assert.strictEqual(task.batchRunning, false)
  assert.strictEqual(task.syncRequired, false)
  console.log('PASS chat mode rejects planned task and new batch submission before preflight')
})().catch(error => {
  console.error(error)
  process.exitCode = 1
})
