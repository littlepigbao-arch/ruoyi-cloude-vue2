// 最小 DOM shim（仅够 Vue 2.6 挂载"纯 HTML 标签"组件并派发真实 click）。
//
// 为什么需要：本仓没有 jsdom / @vue/test-utils，离线也装不上；而任务书要求
// "包含真实 DOM 事件"。既有套件都用"纯 data/computed/methods 调用"绕过 DOM，
// 覆盖不到"按钮 @click 绑定到哪个方法"这类接线错误（复核 BLOCKED 第 1 条）。
//
// 本 shim 只实现 Vue 2 patch/事件所需的最小子集：
//   createElement / createTextNode / createComment / createElementNS
//   appendChild / insertBefore / removeChild / contains
//   tagName / nodeType / childNodes / parentNode / nextSibling / firstChild
//   textContent / setAttribute / removeAttribute / addEventListener / removeEventListener
// 事件派发走真实注册表（dispatchEvent → Vue 注册的 handler），因此是真实事件链路。
'use strict'

function Node (nodeType, nodeName) {
  this.nodeType = nodeType
  this.nodeName = nodeName
  this.tagName = nodeType === 1 ? String(nodeName).toUpperCase() : undefined
  this.childNodes = []
  this.parentNode = null
  this.attributes = Object.create(null)
  this.style = {}
  this._listeners = Object.create(null)
  this._text = ''
  this._id = ''
}

Object.defineProperty(Node.prototype, 'firstChild', {
  get: function () { return this.childNodes.length ? this.childNodes[0] : null }
})
Object.defineProperty(Node.prototype, 'nextSibling', {
  get: function () {
    if (!this.parentNode) return null
    const list = this.parentNode.childNodes
    const i = list.indexOf(this)
    return i >= 0 && i + 1 < list.length ? list[i + 1] : null
  }
})
Object.defineProperty(Node.prototype, 'textContent', {
  get: function () {
    if (this.nodeType === 3 || this.nodeType === 8) return this._text
    return this.childNodes.map(function (c) { return c.textContent }).join('')
  },
  set: function (v) {
    if (this.nodeType === 3 || this.nodeType === 8) { this._text = String(v); return }
    this.childNodes.forEach(function (c) { c.parentNode = null })
    this.childNodes = []
    if (v !== '' && v !== null && v !== undefined) this.appendChild(document.createTextNode(String(v)))
  }
})

Node.prototype.appendChild = function (child) {
  if (child.parentNode) child.parentNode.removeChild(child)
  child.parentNode = this
  this.childNodes.push(child)
  return child
}
Node.prototype.insertBefore = function (child, ref) {
  if (!ref) return this.appendChild(child)
  if (child.parentNode) child.parentNode.removeChild(child)
  const i = this.childNodes.indexOf(ref)
  child.parentNode = this
  if (i < 0) this.childNodes.push(child)
  else this.childNodes.splice(i, 0, child)
  return child
}
Node.prototype.removeChild = function (child) {
  const i = this.childNodes.indexOf(child)
  if (i >= 0) this.childNodes.splice(i, 1)
  child.parentNode = null
  return child
}
Node.prototype.contains = function (node) {
  let cur = node
  while (cur) {
    if (cur === this) return true
    cur = cur.parentNode
  }
  return false
}
Node.prototype.setAttribute = function (name, value) {
  this.attributes[name] = String(value)
  if (name === 'id') this._id = String(value)
}
Node.prototype.getAttribute = function (name) {
  return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null
}
Node.prototype.hasAttribute = function (name) {
  return Object.prototype.hasOwnProperty.call(this.attributes, name)
}
Node.prototype.removeAttribute = function (name) {
  delete this.attributes[name]
  if (name === 'id') this._id = ''
}
Node.prototype.addEventListener = function (type, handler) {
  (this._listeners[type] = this._listeners[type] || []).push(handler)
}
Node.prototype.removeEventListener = function (type, handler) {
  const list = this._listeners[type]
  if (!list) return
  const i = list.indexOf(handler)
  if (i >= 0) list.splice(i, 1)
}
Node.prototype.dispatchEvent = function (event) {
  const type = event && event.type
  const list = (this._listeners[type] || []).slice()
  event = event || {}
  event.target = event.target || this
  event.currentTarget = this
  for (let i = 0; i < list.length; i++) list[i].call(this, event)
  return !event.defaultPrevented
}
/** 便捷：模拟用户点击（走真实监听器）。 */
Node.prototype.click = function () {
  return this.dispatchEvent({ type: 'click' })
}
Object.defineProperty(Node.prototype, 'innerHTML', {
  get: function () { return this.childNodes.map(function (c) { return c.outerHTML || c.textContent }).join('') },
  set: function (v) {
    this.childNodes.forEach(function (c) { c.parentNode = null })
    this.childNodes = []
    if (v !== '' && v !== null && v !== undefined) this.appendChild(document.createTextNode(String(v)))
  }
})
Object.defineProperty(Node.prototype, 'outerHTML', {
  get: function () {
    if (this.nodeType === 3) return this._text
    if (this.nodeType !== 1) return this.innerHTML
    const self = this
    const attrs = Object.keys(this.attributes).map(function (k) {
      return ' ' + k + '="' + self.attributes[k] + '"'
    }).join('')
    const tag = String(this.tagName || this.nodeName).toLowerCase()
    return '<' + tag + attrs + '>' + this.innerHTML + '</' + tag + '>'
  }
})
Node.prototype.querySelector = function (selector) {
  const id = String(selector).replace(/^#/, '')
  const walk = function (node) {
    for (let i = 0; i < node.childNodes.length; i++) {
      const c = node.childNodes[i]
      if (c.nodeType === 1 && (c._id === id || c.tagName === String(selector).toUpperCase())) return c
      const found = walk(c)
      if (found) return found
    }
    return null
  }
  return walk(this)
}

function Document () {
  Node.call(this, 9, '#document')
  this.documentElement = new Node(1, 'html')
  this.body = new Node(1, 'body')
  this.documentElement.appendChild(this.body)
  this.appendChild(this.documentElement)
}
Document.prototype = Object.create(Node.prototype)
Document.prototype.constructor = Document
Document.prototype.createElement = function (tag) { return new Node(1, tag) }
Document.prototype.createElementNS = function (ns, tag) { return new Node(1, tag) }
Document.prototype.createTextNode = function (text) { return new Node(3, '#text') && (function (n) { n._text = String(text); return n })(new Node(3, '#text')) }
Document.prototype.createComment = function (text) { const n = new Node(8, '#comment'); n._text = String(text); return n }
// Vue dev 构建用 createEvent('Event').timeStamp 做 now() 兜底
Document.prototype.createEvent = function (type) {
  return { type: String(type), timeStamp: Date.now(), initEvent: function () {} }
}

const document = new Document()

/** 安装为全局（幂等），返回 { document, Vue 挂载用 } */
function install () {
  if (global.__miniDomInstalled) return global.__miniDom
  global.document = document
  global.window = global.window || global
  // Node 24 的 navigator 是只读 getter：存在就复用，不覆盖
  try {
    if (typeof global.navigator === 'undefined') {
      Object.defineProperty(global, 'navigator', { value: { userAgent: 'mini-dom' }, configurable: true })
    }
  } catch (e) { /* 只读则跳过：Vue 只需要 navigator.userAgent 存在 */ }
  if (global.window) {
    try { global.window.document = document } catch (e) { /* ignore */ }
  }
  global.HTMLElement = Node
  global.Element = Node
  global.Node = Node
  global.Event = function (type, opts) {
    this.type = type
    Object.assign(this, opts || {})
    this.preventDefault = function () { this.defaultPrevented = true }
    this.stopPropagation = function () {}
  }
  global.__miniDomInstalled = true
  global.__miniDom = { document: document, Node: Node, createMount: createMount }
  return global.__miniDom
}

/** 造一个挂载点（真实 element，含 id） */
function createMount (id) {
  const el = document.createElement('div')
  el.setAttribute('id', id || 'app')
  document.body.appendChild(el)
  return el
}

module.exports = { install: install, document: document, Node: Node, createMount: createMount }
