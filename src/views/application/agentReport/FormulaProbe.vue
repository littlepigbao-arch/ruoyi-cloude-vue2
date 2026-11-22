<template>
  <div class="probe">
    <h3>Univer 公式重算策略探针（真实 UI 插件栈）</h3>
    <p class="hint">
      本页在真实浏览器 UI 栈（createUniver + UniverSheetsCorePreset）中逐个策略实证"=A1*B1 能否真的算出 -5627.25"。
      每次策略都新建独立 Univer 实例，结束后销毁；结果以 JSON 打印，可复制留证。
    </p>
    <el-form inline size="mini">
      <el-form-item>
        <el-button type="primary" :loading="running" @click="runAll">运行全部策略</el-button>
      </el-form-item>
      <el-form-item>
        <el-button v-for="s in strategyList" :key="s.name" :disabled="running" @click="runOne(s.name)">{{ s.name }}</el-button>
      </el-form-item>
      <el-form-item>
        <el-button :disabled="running" @click="clearResults">清空结果</el-button>
      </el-form-item>
    </el-form>
    <div ref="host" class="univer-host" />
    <el-alert v-if="error" type="error" :closable="false" :title="'探针错误（原样）'" class="mb8">
      <div class="mono small">{{ error }}</div>
    </el-alert>
    <pre class="mono small result">{{ JSON.stringify(results, null, 2) }}</pre>
  </div>
</template>

<script>
import { createUniver, LocaleType, mergeLocales, defaultTheme, UniverInstanceType } from '@univerjs/presets'
import { UniverSheetsCorePreset } from '@univerjs/preset-sheets-core'
import UniverPresetSheetsCoreZhCN from '@univerjs/preset-sheets-core/locales/zh-CN'
import '@univerjs/presets/lib/styles/preset-sheets-core.css'
import '@univerjs/sheets/lib/facade.js'

const WAIT_APPLY_MS = 6000

export default {
  name: 'FormulaProbe',
  data() {
    return {
      running: false,
      error: null,
      results: [],
      strategyList: [
        { name: 'S1_current_immediate' },
        { name: 'S2_settle_then_facade' },
        { name: 'S3_settle_1000_then_facade' },
        { name: 'S4_setFormula_then_facade' },
        { name: 'S5_formulaFirst_then_facade' },
        { name: 'S6_calculationEnd_wait' },
        { name: 'S7_facade_twice' },
        { name: 'S8_no_trigger_selfcalc' },
        { name: 'S9_setFormula_no_trigger_autorecalc' },
        { name: 'S10_pageStyle_register_in_calc_lane' },
        { name: 'S11_cellDataOnCreate_formula' },
        { name: 'S12_edit_A1_after_import' },
        { name: 'S13_edit_A1_after_save_reload' },
        { name: 'S14_formula_ref_outside_preview' },
        { name: 'S15_spike_A_command_veto' },
        { name: 'S16_spike_C_calc_signal' },
        { name: 'S17_spike_D_save_unknown_key' },
        { name: 'S18_error_propagation_and_barrier' },
        { name: 'S19_spike_A_pause_gate' },
        { name: 'S20_spike_B_origin_equal' },
        { name: 'S21_spike_B4_dispose_late' },
        { name: 'S22_readonly_feasibility' },
        { name: 'S23_readonly_enforcement' }
      ]
    }
  },
  created() {
    // 结果持久化：dev 热重载/误点重跑都不丢证据。
    try {
      const saved = sessionStorage.getItem('c3-formula-probe')
      if (saved) this.results = JSON.parse(saved)
    } catch (e) { /* ignore */ }
  },
  beforeDestroy() { this.dispose() },
  methods: {
    dispose() {
      if (this.univer) {
        try { this.univer.dispose() } catch (e) { /* ignore */ }
      }
      this.univer = null
      this.univerAPI = null
    },
    build() {
      this.dispose()
      const zhCNLocales = mergeLocales({}, UniverPresetSheetsCoreZhCN.default || UniverPresetSheetsCoreZhCN)
      const { univer, univerAPI } = createUniver({
        locale: LocaleType.ZH_CN,
        locales: { [LocaleType.ZH_CN]: zhCNLocales },
        theme: defaultTheme,
        presets: [UniverSheetsCorePreset({ container: this.$refs.host })]
      })
      this.univer = univer
      this.univerAPI = univerAPI
    },
    // 创建 unit 并等待"当前工作簿可读"——记录等待耗时（生命周期证据）。
    async createBookAndWait(id) {
      const t0 = Date.now()
      this.univer.createUnit(UniverInstanceType.UNIVER_SHEET, {
        id,
        name: id,
        sheetOrder: ['s'],
        sheets: { s: { id: 's', name: 'T', rowCount: 20, columnCount: 10 } }
      })
      let book = null
      let polls = 0
      while (Date.now() - t0 < 3000) {
        book = this.univerAPI ? this.univerAPI.getActiveWorkbook() : null
        if (book) break
        polls++
        await this.sleep(20)
      }
      return { book, waitMs: Date.now() - t0, polls }
    },
    sleep(ms) { return new Promise(r => setTimeout(r, ms)) },
    async nextFrame() {
      await new Promise(r => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(() => r()) : setTimeout(r, 16)))
    },
    // 写引用 + 公式缓存值（页面现状口径）。
    writeSeed(sheet) {
      sheet.getRange(0, 0).setValue({ v: 123, t: 2 })
      sheet.getRange(0, 1).setValue({ v: -45.75, t: 2 })
      sheet.getRange(4, 0).setValue({ v: 13, t: 2, f: '=A1*B1' })
    },
    // 有界等待：显示值离开缓存值（应用落地信号）；返回是否离开与耗时。samples 可选，按 100ms 采样留证。
    async waitLeaveCache(range, cached, budgetMs, samples) {
      const t0 = Date.now()
      while (Date.now() - t0 < budgetMs) {
        const v = range.getValues()[0][0]
        if (samples) samples.push({ ms: Date.now() - t0, v })
        if (v !== cached) return { left: true, ms: Date.now() - t0, v }
        await this.sleep(100)
      }
      return { left: false, ms: Date.now() - t0, v: range.getValues()[0][0] }
    },
    // 单个策略执行体：seed 方式 + 触发方式 + 等待方式。
    async runStrategy(name, opts) {
      const rec = { strategy: name, notes: opts.note || '' }
      this.build()
      const created = await this.createBookAndWait('probe-' + name)
      rec.activeWorkbookWaitMs = created.waitMs
      rec.activeWorkbookPolls = created.polls
      rec.activeWorkbookNullOnFirstRead = created.book === null
      if (!created.book) { rec.error = 'getActiveWorkbook 始终为空'; this.record(rec); return rec }
      const sheet = created.book.getActiveSheet()
      const formulaRange = sheet.getRange(4, 0)
      const fe = this.univerAPI && typeof this.univerAPI.getFormula === 'function' ? this.univerAPI.getFormula() : null
      rec.formulaFacadePresent = !!fe
      rec.hasExecuteCalculation = !!(fe && typeof fe.executeCalculation === 'function')
      rec.hasCalculationEnd = !!(fe && typeof fe.calculationEnd === 'function')
      rec.hasSetFormulaOnRange = typeof formulaRange.setFormula === 'function'
      try {
        if (opts.seed === 'setValueWithF') {
          this.writeSeed(sheet)
        } else if (opts.seed === 'setFormula') {
          sheet.getRange(0, 0).setValue({ v: 123, t: 2 })
          sheet.getRange(0, 1).setValue({ v: -45.75, t: 2 })
          formulaRange.setValue(13)
          formulaRange.setFormula('=A1*B1')
        } else if (opts.seed === 'pageStyleRegister') {
          // 修复后页面口径：重放阶段只写 setValue({v,t,f}) 保留缓存；计算 lane 内 setFormula 注册。
          this.writeSeed(sheet)
          rec.preCalcStorage = (() => {
            try {
              const snap = created.book.save()
              const cd = snap && snap.sheets && snap.sheets.s && snap.sheets.s.cellData
              return cd && cd[4] ? cd[4][0] : null
            } catch (e) { return null }
          })()
          formulaRange.setFormula('=A1*B1')
          rec.registeredVia = 'setFormula'
        } else if (opts.seed === 'formulaFirst') {
          formulaRange.setValue(13)
          formulaRange.setFormula('=A1*B1')
          sheet.getRange(0, 0).setValue({ v: 123, t: 2 })
          sheet.getRange(0, 1).setValue({ v: -45.75, t: 2 })
        }
        rec.cachedBeforeTrigger = formulaRange.getValues()[0][0]
        if (opts.settleMs) await this.sleep(opts.settleMs)
        if (opts.frames) { for (let i = 0; i < opts.frames; i++) await this.nextFrame() }

        if (opts.trigger === 'facade') {
          fe.executeCalculation()
        } else if (opts.trigger === 'facadeTwice') {
          fe.executeCalculation()
          await this.sleep(opts.gapMs || 150)
          fe.executeCalculation()
        } else if (opts.trigger === 'calculationEnd') {
          const endPromise = new Promise(resolve => {
            let done = false
            const finish = v => { if (!done) { done = true; resolve(v) } }
            try { fe.calculationEnd(state => finish(state)) } catch (e) { finish('error:' + e.message) }
            setTimeout(() => finish('timeout'), opts.endBudgetMs || 5000)
          })
          fe.executeCalculation()
          rec.calculationEndState = await endPromise
        }
        // 无触发策略：只等待自算
        const samples = opts.samples ? [] : undefined
        const waited = await this.waitLeaveCache(formulaRange, opts.leaveFrom !== undefined ? opts.leaveFrom : rec.cachedBeforeTrigger, opts.waitBudgetMs || WAIT_APPLY_MS, samples)
        if (samples) rec.samples = samples
        rec.leftCache = waited.left
        rec.waitMs = waited.ms
        rec.display = formulaRange.getValues()[0][0]
        const snap = created.book.save()
        rec.storage = snap && snap.sheets && snap.sheets.s && snap.sheets.s.cellData ? snap.sheets.s.cellData[4][0] : null
        rec.formulaReadback = typeof formulaRange.getFormula === 'function' ? formulaRange.getFormula() : null
        rec.expectMatch = rec.display === -5627.25
      } catch (e) {
        rec.error = String((e && e.message) || e)
      }
      this.record(rec)
      return rec
    },
    strategyOptions() {
      return {
        S1_current_immediate: { seed: 'setValueWithF', trigger: 'facade', note: '页面现状：setValue({v,t,f}) 后立刻 executeCalculation' },
        S2_settle_then_facade: { seed: 'setValueWithF', frames: 2, settleMs: 250, trigger: 'facade', note: '写完后等 2 帧 + 250ms 再触发' },
        S3_settle_1000_then_facade: { seed: 'setValueWithF', settleMs: 1000, trigger: 'facade', note: '写完后等 1000ms 再触发' },
        S4_setFormula_then_facade: { seed: 'setFormula', frames: 2, settleMs: 100, trigger: 'facade', note: 'setValue(13) + setFormula(=A1*B1) 后触发' },
        S5_formulaFirst_then_facade: { seed: 'formulaFirst', settleMs: 100, trigger: 'facade', note: '先写公式再写引用值' },
        S6_calculationEnd_wait: { seed: 'setValueWithF', settleMs: 100, trigger: 'calculationEnd', note: '用 calculationEnd 回调判定完成' },
        S7_facade_twice: { seed: 'setValueWithF', settleMs: 100, trigger: 'facadeTwice', gapMs: 200, note: '触发两次，间隔 200ms' },
        S8_no_trigger_selfcalc: { seed: 'setValueWithF', trigger: 'none', note: '不调用任何触发，只观察自算' },
        S9_setFormula_no_trigger_autorecalc: { seed: 'setFormula', trigger: 'none', waitBudgetMs: 3000, samples: true, note: 'setFormula 写入后不做任何显式触发，采样观察是否自动重算（导入不重算守卫的关键事实）' },
        S10_pageStyle_register_in_calc_lane: { seed: 'pageStyleRegister', trigger: 'facade', note: '修复后页面口径：重放 setValue({v,t,f}) 保留缓存 → 计算 lane setFormula 注册 → 触发并等待真实结果' }
      }
    },
    // 记录 + 持久化（热重载/误重跑不丢证据）；同策略重跑覆盖旧记录。
    record(rec) {
      const kept = this.results.filter(r => r.strategy !== rec.strategy)
      kept.push(rec)
      kept.sort((a, b) => String(a.strategy).localeCompare(String(b.strategy)))
      this.results = kept
      try { sessionStorage.setItem('c3-formula-probe', JSON.stringify(this.results)) } catch (e) { /* ignore */ }
    },
    clearResults() {
      this.results = []
      try { sessionStorage.removeItem('c3-formula-probe') } catch (e) { /* ignore */ }
    },
    // 单策略执行（重入保护：并发跑会互相 dispose 实例，结果不可信）。
    async runOne(name) {
      if (this.running) return
      this.running = true
      this.error = null
      try {
        if (name === 'S11_cellDataOnCreate_formula') {
          await this.runCellDataOnCreate()
        } else if (name === 'S12_edit_A1_after_import') {
          await this.runEditPrecedentAfterImport()
        } else if (name === 'S13_edit_A1_after_save_reload') {
          await this.runEditPrecedentAfterReload()
        } else if (name === 'S14_formula_ref_outside_preview') {
          await this.runFormulaRefOutsidePreview()
        } else if (name === 'S15_spike_A_command_veto') {
          await this.runCommandVetoProbe()
        } else if (name === 'S16_spike_C_calc_signal') {
          await this.runCalculationSignalProbe()
        } else if (name === 'S17_spike_D_save_unknown_key') {
          await this.runSaveUnknownKeyProbe()
        } else if (name === 'S18_error_propagation_and_barrier') {
          await this.runErrorPropagationAndBarrierProbe()
        } else if (name === 'S19_spike_A_pause_gate') {
          await this.runPauseGateProbe()
        } else if (name === 'S20_spike_B_origin_equal') {
          await this.runOriginAndEqualValueProbe()
        } else if (name === 'S21_spike_B4_dispose_late') {
          await this.runDisposeLateEventProbe()
        } else if (name === 'S22_readonly_feasibility') {
          await this.runReadOnlyFeasibilityProbe()
        } else if (name === 'S23_readonly_enforcement') {
          await this.runReadOnlyEnforcementProbe()
        } else {
          await this.runStrategy(name, this.strategyOptions()[name] || {})
        }
      } catch (e) {
        this.error = String((e && e.stack) || e)
      } finally {
        this.dispose()
        this.running = false
      }
    },
    // S11（C4 风险验证）：工作簿【初始 cellData 就带 f】（服务端导入的重放形态：
    // completeExcelImport → loadUniverWorkbook(cellData 含 f)），引擎是否在加载时注册公式？
    async runCellDataOnCreate() {
      const rec = { strategy: 'S11_cellDataOnCreate_formula', notes: '创建时 cellData 已含 f（服务端导入重放形态）', samples: [] }
      this.build()
      const t0 = Date.now()
      this.univer.createUnit(UniverInstanceType.UNIVER_SHEET, {
        id: 'probe-s11',
        name: 'probe-s11',
        sheetOrder: ['s'],
        sheets: {
          s: {
            id: 's', name: 'T', rowCount: 20, columnCount: 10,
            cellData: {
              0: { 0: { v: 123, t: 2 }, 1: { v: -45.75, t: 2 } },
              4: { 0: { v: 13, t: 2, f: '=A1*B1' } }
            }
          }
        }
      })
      const book = await this.waitForActiveWorkbookReady(3000)
      rec.activeWorkbookWaitMs = Date.now() - t0
      if (!book) { rec.error = 'getActiveWorkbook 为空'; this.record(rec); return rec }
      const sheet = book.getActiveSheet()
      const range = sheet.getRange(4, 0)
      rec.cachedAtCreate = 13
      rec.readAtCreate = range.getValues()[0][0]
      const preSnap = (() => { try { return book.save().sheets.s.cellData[4][0] } catch (e) { return null } })()
      rec.storageAtCreate = preSnap
      const fe = this.univerAPI && typeof this.univerAPI.getFormula === 'function' ? this.univerAPI.getFormula() : null
      if (fe && typeof fe.executeCalculation === 'function') { try { fe.executeCalculation() } catch (e) { /* ignore */ } }
      const waited = await this.waitLeaveCache(range, 13, 5000, rec.samples)
      rec.leftCache = waited.left
      rec.display = range.getValues()[0][0]
      rec.storage = (() => { try { return book.save().sheets.s.cellData[4][0] } catch (e) { return null } })()
      rec.expectMatch = rec.display === -5627.25
      this.record(rec)
      return rec
    },
    // S11 专用：等 active workbook 且确保引用值已写入（初始数据路径）
    async waitForActiveWorkbookReady(budgetMs) {
      const deadline = Date.now() + (budgetMs || 3000)
      while (Date.now() < deadline) {
        if (this.univerAPI) {
          try { const b = this.univerAPI.getActiveWorkbook(); if (b) return b } catch (e) { /* ignore */ }
        }
        await this.sleep(20)
      }
      return null
    },
    // S12（D-C4-01 反例 1）：导入形态（初始 cellData 含 f）后【修改引用格 A1】，观察 A5 是否重算。
    // 期望若公式已注册：A5 → 新值；若未注册：A5 保持缓存 13。
    async runEditPrecedentAfterImport() {
      return this.runImportShapeThenEdit('S12_edit_A1_after_import', '导入后修改 A1，观察 A5 是否重算', async (ctx) => {
        ctx.sheet.getRange(0, 0).setValue({ v: 200, t: 2 })
        return { edited: 'A1=200', expectIfLive: 200 * -45.75 }
      })
    },
    // S13（反例 2）：保存 → 销毁 → 用快照重载（模拟关闭再打开）→ 再改引用格，检查依赖是否仍在。
    async runEditPrecedentAfterReload() {
      return this.runImportShapeThenEdit('S13_edit_A1_after_save_reload', '保存→关闭→重载后修改 A1，检查公式依赖', async (ctx) => {
        const saved = ctx.book.save()
        const cells = JSON.parse(JSON.stringify(saved.sheets.s.cellData || {}))
        this.dispose()
        this.build()
        const t0 = Date.now()
        this.univer.createUnit(UniverInstanceType.UNIVER_SHEET, {
          id: 'probe-s13', name: 'probe-s13', sheetOrder: ['s'],
          sheets: { s: { id: 's', name: 'T', rowCount: 20, columnCount: 10, cellData: cells } }
        })
        const book2 = await this.waitForActiveWorkbookReady(3000)
        ctx.reloadWaitMs = Date.now() - t0
        if (!book2) return { error: '重载后 getActiveWorkbook 为空' }
        const sheet2 = book2.getActiveSheet()
        ctx.reloadedRead = sheet2.getRange(4, 0).getValues()[0][0]
        ctx.reloadedStorage = (() => { try { return book2.save().sheets.s.cellData[4][0] } catch (e) { return null } })()
        sheet2.getRange(0, 0).setValue({ v: 200, t: 2 })
        ctx.afterEditRange = sheet2.getRange(4, 0)
        ctx.afterEditBook = book2
        return { edited: 'A1=200', expectIfLive: 200 * -45.75 }
      })
    },
    // S14（反例 3）：公式引用【超出前 50 行预览范围】的单元格——不得把不完整预览当完整工作簿计算。
    async runFormulaRefOutsidePreview() {
      const rec = { strategy: 'S14_formula_ref_outside_preview', notes: 'A5 = A100/B1，A100 不在前 50 行预览内（不完整预览不得当完整工作簿计算）' }
      this.build()
      const t0 = Date.now()
      this.univer.createUnit(UniverInstanceType.UNIVER_SHEET, {
        id: 'probe-s14', name: 'probe-s14', sheetOrder: ['s'],
        sheets: {
          s: {
            id: 's', name: 'T', rowCount: 20, columnCount: 10,
            cellData: {
              0: { 1: { v: -45.75, t: 2 } }, // B1 存在；A1/A100 都不在预览里
              4: { 0: { v: 13, t: 2, f: '=A100/B1' } }
            }
          }
        }
      })
      const book = await this.waitForActiveWorkbookReady(3000)
      rec.activeWorkbookWaitMs = Date.now() - t0
      if (!book) { rec.error = 'getActiveWorkbook 为空'; this.record(rec); return rec }
      const sheet = book.getActiveSheet()
      const range = sheet.getRange(4, 0)
      rec.displayBeforeTrigger = range.getValues()[0][0]
      rec.storageBeforeTrigger = (() => { try { return book.save().sheets.s.cellData[4][0] } catch (e) { return null } })()
      const fe = this.univerAPI && typeof this.univerAPI.getFormula === 'function' ? this.univerAPI.getFormula() : null
      if (fe && typeof fe.executeCalculation === 'function') { try { fe.executeCalculation() } catch (e) { /* ignore */ } }
      const samples = []
      const deadline = Date.now() + 5000
      while (Date.now() < deadline) {
        samples.push({ ms: Date.now() - (deadline - 5000), v: range.getValues()[0][0] })
        await this.sleep(250)
      }
      rec.samples = samples
      rec.displayAfter = range.getValues()[0][0]
      rec.storageAfter = (() => { try { return book.save().sheets.s.cellData[4][0] } catch (e) { return null } })()
      rec.formulaReadback = typeof range.getFormula === 'function' ? range.getFormula() : null
      // 判定：若出现"把缺失引用当 0 算出的数值"（如 13→0 或 13→NaN 之外的确定值），即证明
      // 不完整预览被当成完整工作簿计算——这正是必须避免的假结论。
      rec.missingRefComputedAsZero = rec.displayAfter === 0
      rec.changedFromCache = rec.displayAfter !== 13
      this.record(rec)
      return rec
    },
    // 共用：导入形态（初始 cellData 含 f + 缓存 13）→ 编辑引用格 → 采样观察公式格。
    async runImportShapeThenEdit(name, notes, editFn) {
      const rec = { strategy: name, notes, samples: [] }
      this.build()
      const t0 = Date.now()
      this.univer.createUnit(UniverInstanceType.UNIVER_SHEET, {
        id: 'probe-' + name, name: 'probe-' + name, sheetOrder: ['s'],
        sheets: {
          s: {
            id: 's', name: 'T', rowCount: 120, columnCount: 10,
            cellData: {
              0: { 0: { v: 123, t: 2 }, 1: { v: -45.75, t: 2 } },
              4: { 0: { v: 13, t: 2, f: '=A1*B1' } }
            }
          }
        }
      })
      const book = await this.waitForActiveWorkbookReady(3000)
      rec.activeWorkbookWaitMs = Date.now() - t0
      if (!book) { rec.error = 'getActiveWorkbook 为空'; this.record(rec); return rec }
      const ctx = { book, sheet: book.getActiveSheet() }
      rec.beforeEditDisplay = ctx.sheet.getRange(4, 0).getValues()[0][0]
      rec.beforeEditStorage = (() => { try { return book.save().sheets.s.cellData[4][0] } catch (e) { return null } })()
      let editInfo = {}
      try { editInfo = (await editFn(ctx)) || {} } catch (e) { rec.error = String((e && e.message) || e) }
      rec.edit = editInfo
      const range = ctx.afterEditRange || ctx.sheet.getRange(4, 0)
      const finalBook = ctx.afterEditBook || book
      const deadline = Date.now() + 5000
      while (Date.now() < deadline) {
        rec.samples.push({ ms: Date.now() - (deadline - 5000), v: range.getValues()[0][0] })
        await this.sleep(250)
      }
      rec.displayAfterEdit = range.getValues()[0][0]
      rec.storageAfterEdit = (() => { try { return finalBook.save().sheets.s.cellData[4][0] } catch (e) { return null } })()
      rec.recalculated = rec.displayAfterEdit !== 13 && rec.displayAfterEdit !== null
      rec.matchesLiveExpectation = typeof editInfo.expectIfLive === 'number' && rec.displayAfterEdit === editInfo.expectIfLive
      if (rec.reloadedRead !== undefined) { /* S13 附加字段已在 editFn 写入 */ }
      // 把 editFn 写在 ctx 上的重载证据搬到记录里（S13 必填，否则"确实保存→销毁→重载"无法留证）。
      if (ctx.reloadWaitMs !== undefined) rec.reloadWaitMs = ctx.reloadWaitMs
      if (ctx.reloadedRead !== undefined) rec.reloadedRead = ctx.reloadedRead
      if (ctx.reloadedStorage !== undefined) rec.reloadedStorage = ctx.reloadedStorage
      this.record(rec)
      return rec
    },
    // S15（Spike S-A）：命令层是否有"提交前可否决"的拦截点。
    // 做法：①枚举可用的 command/event API；②注册 before 监听并在回调里返回 false，
    // 再执行一次 setValue，观察写入是否被阻止（若无否决能力，值一定会落）。
    async runCommandVetoProbe() {
      const rec = { strategy: 'S15_spike_A_command_veto', notes: '是否存在可否决的 pre-commit 拦截点' }
      this.build()
      const book = await this.createProbeUnit('probe-s15', {
        0: { 0: { v: 1, t: 2 } }
      })
      if (!book) { rec.error = 'getActiveWorkbook 为空'; this.record(rec); return rec }
      const api = this.univerAPI
      const keys = Object.keys(api || {})
      rec.apiCandidates = keys.filter(k => /command|mutation|event|listener|intercept|calculat/i.test(k))
      rec.hasExecuteCommand = typeof api.executeCommand === 'function'
      rec.hasOnCommandExecuted = typeof api.onCommandExecuted === 'function'
      rec.hasBeforeCommandExecuted = typeof api.beforeCommandExecuted === 'function'
      // 深层注入器（若可达）用于枚举 ICommandService 能力
      let cmdSvc = null
      try {
        const inj = this.univer && (this.univer._injector || this.univer.injector)
        if (inj && typeof inj.get === 'function') {
          const proto = Object.getOwnPropertyNames(Object.getPrototypeOf(inj))
          rec.injectorProtoSample = proto.slice(0, 12)
        }
      } catch (e) { rec.injectorError = String((e && e.message) || e) }
      let beforeFired = 0
      let vetoAttempted = false
      const disposables = []
      try {
        if (typeof api.beforeCommandExecuted === 'function') {
          disposables.push(api.beforeCommandExecuted((info) => { beforeFired++; return false /* 尝试否决 */ }))
        }
        if (cmdSvc && typeof cmdSvc.beforeCommandExecuted === 'function') {
          disposables.push(cmdSvc.beforeCommandExecuted(() => { beforeFired++; return false }))
        }
      } catch (e) { rec.listenerError = String((e && e.message) || e) }
      vetoAttempted = beforeFired >= 0
      const sheet = book.getActiveSheet()
      // 第二阶段：直接走 facade 暴露的 _commandService（私有引用，但可达）
      const svc = api._commandService || null
      rec.commandServiceReachable = Boolean(svc)
      if (svc) {
        rec.commandServiceMethods = Object.getOwnPropertyNames(Object.getPrototypeOf(svc)).filter(k => /command|intercept|execute|listener/i.test(k)).slice(0, 14)
        rec.svcHasBefore = typeof svc.beforeCommandExecuted === 'function'
        rec.svcHasIntercept = typeof svc.interceptCommand === 'function'
        let svcFired = 0
        const d = []
        try {
          if (rec.svcHasBefore) d.push(svc.beforeCommandExecuted(() => { svcFired++; return false }))
        } catch (e) { rec.svcListenerError = String((e && e.message) || e) }
        sheet.getRange(2, 0).setValue({ v: 77, t: 2 })
        await this.sleep(150)
        rec.svcBeforeFired = svcFired
        rec.svcVetoValue = sheet.getRange(2, 0).getValues()[0][0]
        rec.svcVetoEffective = rec.svcVetoValue !== 77
        d.forEach(x => { try { x && x.dispose && x.dispose() } catch (e) { /* ignore */ } })
      }
      sheet.getRange(1, 0).setValue({ v: 99, t: 2 })
      await this.sleep(150)
      rec.beforeListenerFired = beforeFired
      rec.valueAfterVetoAttempt = sheet.getRange(1, 0).getValues()[0][0]
      rec.vetoEffective = rec.valueAfterVetoAttempt !== 99
      rec.vetoAttempted = vetoAttempted
      disposables.forEach(d => { try { d && d.dispose && d.dispose() } catch (e) { /* ignore */ } })
      this.record(rec)
      return rec
    },
    // S16（Spike S-C）：注册公式后，能否拿到"本次计算完成"的可订阅信号。
    async runCalculationSignalProbe() {
      const rec = { strategy: 'S16_spike_C_calc_signal', notes: '能否订阅本次计算的完成事件（与结果值无关）' }
      this.build()
      const book = await this.createProbeUnit('probe-s16', {
        0: { 0: { v: 123, t: 2 }, 1: { v: -45.75, t: 2 } },
        4: { 0: { v: 13, t: 2, f: '=A1*B1' } }
      })
      if (!book) { rec.error = 'getActiveWorkbook 为空'; this.record(rec); return rec }
      const api = this.univerAPI
      rec.apiCandidates = Object.keys(api || {}).filter(k => /command|mutation|event|listener|calculat/i.test(k))
      const events = []
      const appliedCellEvents = []
      const disposables = []
      const push = (src, info) => {
        events.push({ src, t: Date.now(), id: info && (info.id || info.mutationId || ''), sample: JSON.stringify(info || {}).slice(0, 160) })
        // 追踪目标格 (row=4,col=0) 的 set-range-values 载荷——用于判定"结果落地事件"是否可观测
        const id = info && info.id
        if (id === 'sheet.mutation.set-range-values' && info && info.params && info.params.cellValue) {
          const cell = info.params.cellValue && info.params.cellValue[4] && info.params.cellValue[4][0]
          if (cell) appliedCellEvents.push({ t: Date.now(), cell: JSON.parse(JSON.stringify(cell)) })
        }
      }
      try {
        if (typeof api.onCommandExecuted === 'function') disposables.push(api.onCommandExecuted((info) => push('onCommandExecuted', info)))
      } catch (e) { rec.cmdListenerError = String((e && e.message) || e) }
      try {
        if (typeof api.onMutationExecuted === 'function') disposables.push(api.onMutationExecuted((info) => push('onMutationExecuted', info)))
      } catch (e) { rec.mutationListenerError = String((e && e.message) || e) }
      const fe = typeof api.getFormula === 'function' ? api.getFormula() : null
      rec.hasCalculationEnd = !!(fe && typeof fe.calculationEnd === 'function')
      let calcEndState = null
      let calcEndAt = null
      if (fe && typeof fe.calculationEnd === 'function') {
        const t0 = Date.now()
        fe.calculationEnd((state) => { calcEndState = state; calcEndAt = Date.now() - t0 })
      }
      const range = book.getActiveSheet().getRange(4, 0)
      const tReg = Date.now()
      range.setFormula('=A1*B1')
      const deadline = Date.now() + 5000
      while (Date.now() < deadline) {
        await this.sleep(100)
        if (range.getValues()[0][0] === -5627.25) break
      }
      rec.registerToResultMs = Date.now() - tReg
      rec.result = range.getValues()[0][0]
      rec.calculationEndState = calcEndState
      rec.calculationEndMs = calcEndAt
      rec.commandEvents = events.filter(e => e.src === 'onCommandExecuted').length
      rec.mutationEvents = events.filter(e => e.src === 'onMutationExecuted').length
      rec.eventIdsSample = [...new Set(events.map(e => e.id).filter(Boolean))].slice(0, 8)
      rec.eventsAroundCalc = events.filter(e => /formula|value|cell/i.test(e.id)).slice(0, 6)
      rec.appliedCellEvents = appliedCellEvents
      rec.appliedWithResult = appliedCellEvents.some(e => e.cell && e.cell.v === -5627.25)
      disposables.forEach(d => { try { d && d.dispose && d.dispose() } catch (e) { /* ignore */ } })
      this.record(rec)
      return rec
    },
    // S17（Spike S-D）：save() 是否原样保留未知顶层键（决定能否在 snapshot 顶层放 __c4 元数据）。
    async runSaveUnknownKeyProbe() {
      const rec = { strategy: 'S17_spike_D_save_unknown_key', notes: 'save() 是否保留未知顶层键' }
      this.build()
      const t0 = Date.now()
      this.univer.createUnit(UniverInstanceType.UNIVER_SHEET, {
        id: 'probe-s17', name: 'probe-s17', sheetOrder: ['s'],
        sheets: { s: { id: 's', name: 'T', rowCount: 10, columnCount: 5, cellData: { 0: { 0: { v: 1, t: 2 } } } } },
        __c4probe: { marker: 'keep-me', nested: { a: 1 } }
      })
      const book = await this.waitForActiveWorkbookReady(3000)
      rec.activeWorkbookWaitMs = Date.now() - t0
      if (!book) { rec.error = 'getActiveWorkbook 为空'; this.record(rec); return rec }
      const snap = book.save()
      rec.snapshotTopKeys = Object.keys(snap || {})
      rec.unknownKeyPreserved = Object.prototype.hasOwnProperty.call(snap || {}, '__c4probe')
      rec.unknownKeyValue = rec.unknownKeyPreserved ? snap.__c4probe : null
      // 二次往返：用快照重建后再 save，是否仍保留
      if (rec.unknownKeyPreserved) {
        this.dispose()
        this.build()
        this.univer.createUnit(UniverInstanceType.UNIVER_SHEET, snap)
        const book2 = await this.waitForActiveWorkbookReady(3000)
        const snap2 = book2 ? book2.save() : null
        rec.unknownKeySurvivesRoundTrip = Boolean(snap2 && Object.prototype.hasOwnProperty.call(snap2, '__c4probe'))
      }
      this.record(rec)
      return rec
    },
    // 统一的小工具：建 unit 并等 active workbook。
    async createProbeUnit(id, cellData) {
      this.univer.createUnit(UniverInstanceType.UNIVER_SHEET, {
        id, name: id, sheetOrder: ['s'],
        sheets: { s: { id: 's', name: 'T', rowCount: 30, columnCount: 10, cellData } }
      })
      return this.waitForActiveWorkbookReady(3000)
    },
    // S18（Spike S-A2 + P1-1 语义）：①错误值是否向下游传播（SUM/乘法不吃掉错误）；
    // ②"事后屏障"是否能在计算前把不可判定输入改写为错误值（决定能否不做 pre-commit 拦截）。
    async runErrorPropagationAndBarrierProbe() {
      const rec = { strategy: 'S18_error_propagation_and_barrier', notes: '错误值传播 + 事后屏障时序' }
      this.build()
      const book = await this.createProbeUnit('probe-s18', {
        0: { 0: { v: 123, t: 2 }, 1: { v: -45.75, t: 2 } },
        5: { 0: { v: null, t: null, f: '=A1*B1' } }
      })
      if (!book) { rec.error = 'getActiveWorkbook 为空'; this.record(rec); return rec }
      const sheet = book.getActiveSheet()
      const a5 = sheet.getRange(5, 0)
      a5.setFormula('=A1*B1')
      await this.sleep(800)
      rec.a5Initial = a5.getValues()[0][0]

      // ① 错误值传播：把 A1 写成错误字符串，看 A5 是否得到错误而非数值
      sheet.getRange(0, 0).setValue({ v: '#REF!', t: 1 })
      await this.sleep(800)
      rec.afterErrorInPrecedent = { a1: sheet.getRange(0, 0).getValues()[0][0], a5: a5.getValues()[0][0] }
      rec.errorPropagates = typeof rec.afterErrorInPrecedent.a5 === 'string' && /^#/.test(rec.afterErrorInPrecedent.a5)

      // ② 事后屏障：恢复 A1 数值，注册屏障——检测到 A1 被写成公式（不可判定）时立刻改错误值
      sheet.getRange(0, 0).setValue({ v: 123, t: 2 })
      await this.sleep(600)
      rec.a5AfterRestore = a5.getValues()[0][0]
      const api = this.univerAPI
      let barrierFired = 0
      let observed = []
      let barrierDisposable = null
      if (typeof api.onCommandExecuted === 'function') {
        barrierDisposable = api.onCommandExecuted((info) => {
          if (!info || info.id !== 'sheet.mutation.set-range-values') return
          const cv = info.params && info.params.cellValue
          const cell = cv && cv[0] && cv[0][0]
          if (!cell || !cell.f) return
          observed.push({ t: Date.now(), cell: JSON.parse(JSON.stringify(cell)), a5: a5.getValues()[0][0] })
          barrierFired++
          // 同一回调内立即改写为错误值（模拟"发现不可判定 → 阻断"）
          try { sheet.getRange(0, 0).setValue({ v: '#REF!', t: 1 }) } catch (e) { /* ignore */ }
        })
      }
      rec.barrierRegistered = Boolean(barrierDisposable)
      const t0 = Date.now()
      // 模拟用户输入不可判定公式（引用越界）：=A200
      sheet.getRange(0, 0).setFormula('=A200')
      await this.sleep(1500)
      rec.barrier = {
        fired: barrierFired,
        msToFirstFire: observed.length ? observed[0].t - t0 : null,
        a5AtFire: observed.length ? observed[0].a5 : null,
        a1Final: sheet.getRange(0, 0).getValues()[0][0],
        a5Final: a5.getValues()[0][0],
        observed
      }
      rec.barrierPreventedWrongValue = rec.barrier.a5Final !== 0
      try { barrierDisposable && barrierDisposable.dispose && barrierDisposable.dispose() } catch (e) { /* ignore */ }
      this.record(rec)
      return rec
    },
    // S19（SP-A）：计算暂停/恢复能否提供"顺序保证"（而非时间余量）。
    async runPauseGateProbe() {
      const rec = { strategy: 'S19_spike_A_pause_gate', notes: '暂停→改前驱→恢复 的顺序保证' }
      this.build()
      const book = await this.createProbeUnit('probe-s19', {
        0: { 0: { v: 123, t: 2 }, 1: { v: -45.75, t: 2 } },
        4: { 0: { v: null, t: null, f: '=A1*B1' } }
      })
      if (!book) { rec.error = 'getActiveWorkbook 为空'; this.record(rec); return rec }
      const sheet = book.getActiveSheet()
      const a5 = sheet.getRange(4, 0)
      const fe = this.univerAPI && typeof this.univerAPI.getFormula === 'function' ? this.univerAPI.getFormula() : null
      rec.hasStopCalculation = !!(fe && typeof fe.stopCalculation === 'function')
      rec.hasExecuteCalculation = !!(fe && typeof fe.executeCalculation === 'function')
      rec.facadeMethods = fe ? Object.getOwnPropertyNames(Object.getPrototypeOf(fe)).filter(k => /calc|formula|stop|start|pause|mode/i.test(k)) : []
      a5.setFormula('=A1*B1')
      const waitResult = async (budget) => {
        const t0 = Date.now()
        while (Date.now() - t0 < budget) {
          const v = a5.getValues()[0][0]
          if (typeof v === 'number' && Number.isFinite(v) && v !== 13 && v !== null) return { v, ms: Date.now() - t0 }
          await this.sleep(100)
        }
        return { v: a5.getValues()[0][0], ms: Date.now() - t0, timeout: true }
      }
      rec.initial = await waitResult(3000)
      let appliedCount = 0
      const seen = new Set()
      const dispo = typeof this.univerAPI.onCommandExecuted === 'function'
        ? this.univerAPI.onCommandExecuted((info) => {
          if (!info || info.id !== 'sheet.mutation.set-range-values') return
          const cell = info.params && info.params.cellValue && info.params.cellValue[4] && info.params.cellValue[4][0]
          if (cell && cell.v !== null && cell.v !== undefined) { appliedCount++; seen.add(String(cell.v)) }
        })
        : null
      let paused = false
      if (rec.hasStopCalculation) {
        try { fe.stopCalculation(); paused = true } catch (e) { rec.pauseError = String((e && e.message) || e) }
      }
      rec.paused = paused
      sheet.getRange(0, 0).setValue({ v: 300, t: 2 })
      await this.sleep(700)
      rec.afterEditWhilePaused1 = a5.getValues()[0][0]
      sheet.getRange(0, 0).setValue({ v: 400, t: 2 })
      await this.sleep(700)
      rec.afterEditWhilePaused2 = a5.getValues()[0][0]
      rec.silentWhilePaused = rec.afterEditWhilePaused1 === rec.initial.v && rec.afterEditWhilePaused2 === rec.initial.v
      if (paused && fe && typeof fe.executeCalculation === 'function') {
        try { fe.executeCalculation() } catch (e) { rec.resumeError = String((e && e.message) || e) }
      }
      rec.afterResume = await waitResult(5000)
      rec.expectedAfterResume = 400 * -45.75
      rec.resumeCorrect = rec.afterResume.v === rec.expectedAfterResume
      rec.appliedCountAfterResume = appliedCount
      rec.appliedValues = [...seen]
      try { dispo && dispo.dispose && dispo.dispose() } catch (e) { /* ignore */ }
      this.record(rec)
      return rec
    },
    // S20（SP-B）：载荷能否区分"用户写入"与"引擎结果"；等值结果是否仍发事件。
    async runOriginAndEqualValueProbe() {
      const rec = { strategy: 'S20_spike_B_origin_equal', notes: '来源区分 + 等值结果事件' }
      this.build()
      const book = await this.createProbeUnit('probe-s20', {
        0: { 0: { v: 50, t: 2 }, 1: { v: 50, t: 2 } },
        4: { 0: { v: null, t: null, f: '=A1+B1' } }
      })
      if (!book) { rec.error = 'getActiveWorkbook 为空'; this.record(rec); return rec }
      const sheet = book.getActiveSheet()
      const a5 = sheet.getRange(4, 0)
      const events = []
      const dispo = typeof this.univerAPI.onCommandExecuted === 'function'
        ? this.univerAPI.onCommandExecuted((info) => {
          if (!info || info.id !== 'sheet.mutation.set-range-values') return
          const cv = info.params && info.params.cellValue
          const cell = cv && cv[4] && cv[4][0]
          const a1 = cv && cv[0] && cv[0][0]
          events.push({ t: Date.now(), cell: cell ? JSON.parse(JSON.stringify(cell)) : null, a1: a1 ? JSON.parse(JSON.stringify(a1)) : null, paramsKeys: info.params ? Object.keys(info.params) : [], sample: JSON.stringify(info.params || {}).slice(0, 300) })
        })
        : null
      a5.setFormula('=A1+B1')
      await this.sleep(1200)
      rec.initialA5 = a5.getValues()[0][0]
      const markUser = events.length
      sheet.getRange(0, 0).setValue({ v: 60, t: 2 })
      sheet.getRange(0, 1).setValue({ v: 40, t: 2 })
      await this.sleep(1500)
      rec.equalValueA5 = a5.getValues()[0][0]
      rec.equalValueHeld = rec.equalValueA5 === 100
      const afterEqual = events.slice(markUser)
      rec.resultEventOnEqualValue = afterEqual.some(e => e.cell && typeof e.cell.v === 'number')
      const userEvents = afterEqual.filter(e => e.a1 && typeof e.a1.v === 'number')
      const engineEvents = afterEqual.filter(e => e.cell && typeof e.cell.v === 'number')
      rec.userEventParamsKeys = userEvents.length ? userEvents[0].paramsKeys : []
      rec.engineEventParamsKeys = engineEvents.length ? engineEvents[0].paramsKeys : []
      rec.userEventSample = userEvents.length ? userEvents[0].sample : null
      rec.engineEventSample = engineEvents.length ? engineEvents[0].sample : null
      rec.paramKeysDiffer = JSON.stringify(rec.userEventParamsKeys) !== JSON.stringify(rec.engineEventParamsKeys)
      rec.eventsAfterEqualEdit = afterEqual.slice(0, 6)
      try { dispo && dispo.dispose && dispo.dispose() } catch (e) { /* ignore */ }
      this.record(rec)
      return rec
    },
    // S21（T-B4）：dispose 后迟到事件；重建后串扰/双发。
    async runDisposeLateEventProbe() {
      const rec = { strategy: 'S21_spike_B4_dispose_late', notes: 'dispose 后迟到事件与重建串扰' }
      this.build()
      const book = await this.createProbeUnit('probe-s21', {
        0: { 0: { v: 123, t: 2 }, 1: { v: -45.75, t: 2 } },
        4: { 0: { v: null, t: null, f: '=A1*B1' } }
      })
      if (!book) { rec.error = 'getActiveWorkbook 为空'; this.record(rec); return rec }
      const uh = []
      const dispo = typeof this.univerAPI.onCommandExecuted === 'function'
        ? this.univerAPI.onCommandExecuted((info) => uh.push({ t: Date.now(), id: info && info.id, unitId: info && info.params && info.params.unitId }))
        : null
      const sheet = book.getActiveSheet()
      sheet.getRange(4, 0).setFormula('=A1*B1')
      // 等初值真正落地（最多 3s），否则 dispose 时还没有结果，迟到事件无从观察
      const tWait = Date.now()
      while (Date.now() - tWait < 3000) {
        const v = sheet.getRange(4, 0).getValues()[0][0]
        if (typeof v === 'number' && Number.isFinite(v)) break
        await this.sleep(100)
      }
      rec.beforeDisposeLastValue = sheet.getRange(4, 0).getValues()[0][0]
      sheet.getRange(0, 0).setValue({ v: 777, t: 2 })
      const tDispose = Date.now()
      this.dispose()
      const afterDisposeMark = uh.length
      await this.sleep(2500)
      const stale = uh.filter(e => e.t > tDispose)
      rec.eventsAfterDispose = stale.length
      rec.staleUnitIds = [...new Set(stale.map(e => e.unitId).filter(Boolean))]
      rec.staleFilterable = stale.length === 0 || stale.every(e => e.unitId && e.unitId === 'probe-s21')
      this.build()
      const book2 = await this.createProbeUnit('probe-s21', {
        0: { 0: { v: 1, t: 2 }, 1: { v: 2, t: 2 } },
        4: { 0: { v: null, t: null, f: '=A1*B1' } }
      })
      rec.rebuilt = Boolean(book2)
      // 重建后的实例有自己的 API：旧监听器随旧实例失效，必须在**新 API** 上重新注册，
      // 否则会把"监听已失效"误读成"零事件"（上一版即此错误）。
      const rebuiltEvents = []
      let dispo2 = null
      if (book2 && typeof this.univerAPI.onCommandExecuted === 'function') {
        dispo2 = this.univerAPI.onCommandExecuted((info) => {
          if (!info || info.id !== 'sheet.mutation.set-range-values') return
          rebuiltEvents.push({ t: Date.now(), unitId: info.params && info.params.unitId, cell: info.params && info.params.cellValue ? JSON.parse(JSON.stringify(info.params.cellValue)) : null })
        })
      }
      if (book2) {
        book2.getActiveSheet().getRange(4, 0).setFormula('=A1*B1')
        const t2 = Date.now()
        while (Date.now() - t2 < 3000) {
          const v = book2.getActiveSheet().getRange(4, 0).getValues()[0][0]
          if (typeof v === 'number' && Number.isFinite(v)) break
          await this.sleep(100)
        }
        rec.eventsAfterRebuild = rebuiltEvents.length
        rec.rebuildUnitIds = [...new Set(rebuiltEvents.map(e => e.unitId).filter(Boolean))]
        rec.rebuiltValue = book2.getActiveSheet().getRange(4, 0).getValues()[0][0]
        rec.rebuiltResultCoherent = rec.rebuiltValue === (1 * 2)
      }
      try { dispo2 && dispo2.dispose && dispo2.dispose() } catch (e) { /* ignore */ }
      try { dispo && dispo.dispose && dispo.dispose() } catch (e) { /* ignore */ }
      this.record(rec)
      return rec
    },
    // S22（决定路线②是否可行的关键）：只读/保护能否"按构造"保证输入隔离。
    // 若工作表可设为只读（原生编辑被拦），而程序化 API 写入仍可用 → "受控编辑入口"成立：
    // 校验发生在写入之前，不依赖任何时间余量。
    async runReadOnlyFeasibilityProbe() {
      const rec = { strategy: 'S22_readonly_feasibility', notes: '只读/保护 与 程序化写入的兼容性' }
      this.build()
      const book = await this.createProbeUnit('probe-s22', {
        0: { 0: { v: 123, t: 2 }, 1: { v: -45.75, t: 2 } },
        4: { 0: { v: null, t: null, f: '=A1*B1' } }
      })
      if (!book) { rec.error = 'getActiveWorkbook 为空'; this.record(rec); return rec }
      const api = this.univerAPI
      const sheet = book.getActiveSheet()
      rec.workbookMethods = Object.getOwnPropertyNames(Object.getPrototypeOf(book)).filter(k => /protect|permission|protect|readonly|edit|permission/i.test(k))
      rec.sheetMethods = Object.getOwnPropertyNames(Object.getPrototypeOf(sheet)).filter(k => /protect|permission|readonly|edit/i.test(k))
      rec.rangeMethods = Object.getOwnPropertyNames(Object.getPrototypeOf(sheet.getRange(0, 0))).filter(k => /protect|permission|readonly|edit/i.test(k))
      rec.apiMethods = Object.keys(api || {}).filter(k => /protect|permission|readonly/i.test(k))
      // 是否存在权限/保护服务（侵入式探测，只读）
      const cand = []
      for (const k of ['setSheetPermission', 'getSheetPermission', 'setWorkbookPermission', 'protect', 'unprotect', 'setProtection']) {
        if (typeof api[k] === 'function') cand.push('api.' + k)
        if (typeof sheet[k] === 'function') cand.push('sheet.' + k)
        if (typeof book[k] === 'function') cand.push('book.' + k)
      }
      rec.permissionCandidates = cand
      // 若 sheet 支持 protect()，尝试保护后仍用 API 写入，验证"保护只拦交互、不拦程序化写入"
      if (typeof sheet.protect === 'function') {
        try { sheet.protect(); rec.protectedOk = true } catch (e) { rec.protectError = String((e && e.message) || e) }
      }
      if (typeof sheet.setProtection === 'function') {
        try { sheet.setProtection({ protected: true }); rec.setProtectionOk = true } catch (e) { rec.setProtectionError = String((e && e.message) || e) }
      }
      try {
        sheet.getRange(0, 0).setValue({ v: 200, t: 2 })
        sheet.getRange(4, 0).setFormula('=A1*B1')
        await this.sleep(1200)
        rec.apiWriteAfterProtect = { a1: sheet.getRange(0, 0).getValues()[0][0], a5: sheet.getRange(4, 0).getValues()[0][0] }
        rec.apiWriteStillWorks = rec.apiWriteAfterProtect.a5 === 200 * -45.75
      } catch (e) { rec.apiWriteError = String((e && e.message) || e) }
      this.record(rec)
      return rec
    },
    // S23（只读强制）：能否通过"注销编辑命令"让 UI 侧编辑失效（API 直写仍可用）。
    async runReadOnlyEnforcementProbe() {
      const rec = { strategy: 'S23_readonly_enforcement', notes: '注销编辑命令 → UI 编辑失效、API 直写仍可用' }
      this.build()
      const book = await this.createProbeUnit('probe-s23', { 0: { 0: { v: 1, t: 2 } } })
      if (!book) { rec.error = 'getActiveWorkbook 为空'; this.record(rec); return rec }
      const svc = this.univerAPI._commandService || null
      rec.commandServiceReachable = Boolean(svc)
      if (!svc) { this.record(rec); return rec }
      const ids = ['sheet.command.set-range-values', 'sheet.command.paste', 'sheet.command.set-range-formula', 'sheet.command.fill', 'sheet.command.fill-range']
      rec.commandPresence = ids.map(id => ({ id, has: typeof svc.hasCommand === 'function' ? svc.hasCommand(id) : null }))
      // 注销可编辑命令
      const removed = []
      for (const id of ids) {
        try { if (typeof svc.unregisterCommand === 'function' && svc.hasCommand(id)) { svc.unregisterCommand(id); removed.push(id) } } catch (e) { /* ignore */ }
      }
      rec.unregistered = removed
      // 模拟 UI 侧编辑：直接走命令服务（编辑器实际路径）
      const sheet = book.getActiveSheet()
      let uiResult = null, uiError = null
      try { uiResult = await svc.executeCommand('sheet.command.set-range-values', { unitId: 'probe-s23', subUnitId: 's', range: { startRow: 1, endRow: 1, startColumn: 0, endColumn: 0 }, value: 'x' }) } catch (e) { uiError = String((e && e.message) || e) }
      rec.uiEditResult = uiResult
      rec.uiEditError = uiError
      rec.valueAfterUiAttempt = sheet.getRange(1, 0).getValues()[0][0]
      rec.uiEditBlocked = rec.valueAfterUiAttempt !== 'x'
      // API 直写（我们自己的渲染/数据装载路径）是否仍可用
      try {
        sheet.getRange(2, 0).setValue({ v: 42, t: 2 })
        rec.apiWriteValue = sheet.getRange(2, 0).getValues()[0][0]
        rec.apiWriteStillWorks = rec.apiWriteValue === 42
      } catch (e) { rec.apiWriteError = String((e && e.message) || e) }
      this.record(rec)
      return rec
    },
    async runAll() {
      if (this.running) return // 重入保护
      this.running = true
      this.error = null
      try {
        const opts = this.strategyOptions()
        for (const s of this.strategyList) {
          await this.runStrategy(s.name, opts[s.name] || {})
        }
      } catch (e) {
        this.error = String((e && e.stack) || e)
      } finally {
        this.dispose()
        this.running = false
      }
    }
  }
}
</script>

<style scoped>
.probe { padding: 12px; }
.hint { color: #666; font-size: 12px; }
.univer-host { height: 320px; border: 1px dashed #ccc; margin: 8px 0; }
.result { background: #f5f5f5; padding: 8px; max-height: 380px; overflow: auto; }
.mono { font-family: Consolas, Monaco, monospace; }
.small { font-size: 12px; }
.mb8 { margin-bottom: 8px; }
</style>
