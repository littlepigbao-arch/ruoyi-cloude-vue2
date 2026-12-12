// C4 前端收口·切片 1 回归：LARGE_DATA_AUTOSAVE_DELAY_MS 有单位配置 + 自动保存时序。
// Bug 史实：原常量 1000 * 60 * 1000 = 60,000,000ms = 1000 分钟 = 16h40m，
// 大数据模式（largeDataMode && !strict）的延后自动保存在会话内永不触发。
// 复用 b10-import-ui-regression.cjs 的 .vue 装载模式（babel 抽 script + vm + data()/methods 绑定），
// setTimeout 用可编程记录桩：记录 (fn, delay)，可手动触发。
// 边界：只断言时序与配置来源，不断言分段进度/真实数量（属后续切片）。
// 无真实浏览器/无后端/无网络。
const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('assert');
const root=path.resolve(__dirname,'../..');
const babel=require(path.join(root,'node_modules/@babel/core'));
const plugin=require(path.join(root,'node_modules/@babel/plugin-transform-modules-commonjs'));
const sourceRoot=process.env.A1_SOURCE_ROOT||root;
const vueFile=path.join(sourceRoot,'src/views/application/agentReport/index.vue');
let failures=0,passed=0;
// 相对依赖模块（change-capture/working-state-sync/excel-export 等）可缓存；index.vue 按沙箱环境重复求值。
const plainCache=new Map();
function loadPlain(file){
 if(plainCache.has(file))return plainCache.get(file);
 const src=fs.readFileSync(file,'utf8');
 const module={exports:{}};
 const code=babel.transformSync(src,{configFile:false,babelrc:false,plugins:[plugin]}).code;
 vm.runInNewContext(code,{module,exports:module.exports,console,performance,
  setTimeout:()=>0,clearTimeout:()=>{},setInterval:()=>0,clearInterval:()=>{},
  require:name=>{
   if(name.startsWith('.')){const t=path.resolve(path.dirname(file),name+(path.extname(name)?'':'.js'));if(t.endsWith('.vue'))return{};return loadPlain(t)}
   return{};
  }},{filename:file});
 plainCache.set(file,module.exports);return module.exports;
}
// sandboxEnv 为 undefined：vm 上下文不注入 process（b10 系沙箱形态）；
// 为对象时注入 process={env:sandboxEnv}（c3 系沙箱形态）。两种形态都必须能装载并取到正确默认值。
function loadComponent(sandboxEnv){
 let src=fs.readFileSync(vueFile,'utf8');
 src=src.match(/<script>([\s\S]*?)<\/script>/)[1];
 const module={exports:{}};
 const timers=[],cleared=[];
 const sandbox={
  module,exports:module.exports,console,performance,Blob,
  sessionStorage:{setItem(){},getItem(){return null},removeItem(){}},
  // 可编程记录桩：记录 (fn, delay) 且可手动触发 fn
  setTimeout:(fn,delay)=>{const id=timers.length+1;timers.push({id,fn,delay});return id},
  clearTimeout:id=>{cleared.push(id)},
  setInterval:()=>0,clearInterval:()=>{},
  require:name=>{
   if(name==='@/api/ai/agent'||name==='@/api/ai/workbook')return new Proxy({},{get:()=>()=>Promise.resolve({code:200,data:{}})});
   if(name.startsWith('.')){const t=path.resolve(path.dirname(vueFile),name+(path.extname(name)?'':'.js'));if(t.endsWith('.vue'))return{};return loadPlain(t)}
   return{};
  }
 };
 if(sandboxEnv!==undefined)sandbox.process={env:sandboxEnv};
 vm.runInNewContext(babel.transformSync(src,{configFile:false,babelrc:false,plugins:[plugin]}).code,sandbox,{filename:vueFile});
 return{component:module.exports.default,timers,cleared};
}
function page(sandboxEnv){
 const {component:c,timers,cleared}=loadComponent(sandboxEnv);
 const p=c.data();
 for(const[k,v]of Object.entries(c.methods))p[k]=v.bind(p);
 p.currentDocumentId=1;p.currentBranchId=2;
 p.pendingChanges=[{type:'cell-edit'}];
 p.largeDataMode=true;
 // 2026-12-11 自动保存默认改为关闭：本 spec 验证的是“开启后”的既有自动保存时序，页面夹具显式开启。
 p.autoSaveEnabled=true;
 const calls=[];
 p.performAutosaveWorkingState=strict=>{calls.push(strict);return Promise.resolve({code:200,data:{}})};
 return{p,timers,cleared,calls};
}
async function test(name,fn){try{await fn();passed++;console.log('PASS '+name)}catch(e){failures++;console.error('FAIL '+name+': '+e.stack)}}
;(async()=>{
await test('反例1(红) largeDataMode 非严格走延后：定时器被安排、delay<=120000、手动触发后执行 performAutosaveWorkingState',async()=>{
 const {p,timers,calls}=page();
 const ret=p.autosaveWorkingState(false);
 assert.ok(ret&&typeof ret.then==='function','返回 promise');
 assert.equal(timers.length,1,'延后分支必须安排定时器');
 assert.ok(timers[0].delay<=120000,'记录到的 delay='+timers[0].delay+' 必须 <= 120000（bug 常量 60000000 应 FAIL）');
 await ret;
 assert.equal(calls.length,0,'延后分支不应立即保存');
 timers[0].fn();
 assert.deepEqual(calls,[false],'手动触发后执行 performAutosaveWorkingState(false)');
});
await test('正例2 strict=true 不经定时器直接同步保存：performAutosaveWorkingState(true) 被直接调用且 setTimeout 未被调用',async()=>{
 const {p,timers,calls}=page();
 const ret=p.autosaveWorkingState(true);
 await ret;
 assert.deepEqual(calls,[true],'strict 立即保存');
 assert.equal(timers.length,0,'strict 不安排定时器');
});
await test('正例3 非 largeDataMode 不走延后分支：直接保存且无定时器',async()=>{
 const {p,timers,calls}=page();
 p.largeDataMode=false;
 await p.autosaveWorkingState(false);
 assert.deepEqual(calls,[false],'非大数据模式立即保存');
 assert.equal(timers.length,0,'非大数据模式不安排定时器');
});
await test('反例4(红) env 未配置默认 60000：无 process 沙箱与 process.env={} 沙箱均取默认；配置 120000 时读取生效',async()=>{
 const noProcess=page(undefined);
 noProcess.p.autosaveWorkingState(false);
 assert.equal(noProcess.timers.length,1,'无 process 沙箱也必须能装载并安排定时器');
 assert.equal(noProcess.timers[0].delay,60000,'无 process 沙箱 delay='+noProcess.timers[0].delay+' 应为默认 60000（bug 常量 60000000 应 FAIL）');
 const emptyEnv=page({});
 emptyEnv.p.autosaveWorkingState(false);
 assert.equal(emptyEnv.timers[0].delay,60000,'process.env 未配置该变量时 delay 应为默认 60000');
 const configured=page({VUE_APP_LARGE_DATA_AUTOSAVE_DELAY_MS:'120000'});
 configured.p.autosaveWorkingState(false);
 assert.equal(configured.timers[0].delay,120000,'env 配置 120000 时 delay 应为 120000（有单位配置读取生效）');
});
await test('兜底守卫 pendingChanges 为空：任何分支都不安排定时器也不保存',async()=>{
 for(const largeDataMode of [true,false]){
  const {p,timers,calls}=page();
  p.largeDataMode=largeDataMode;
  p.pendingChanges=[];
  await p.autosaveWorkingState(false);
  assert.equal(timers.length,0,'largeDataMode='+largeDataMode+' 空变更不安排定时器');
  assert.equal(calls.length,0,'largeDataMode='+largeDataMode+' 空变更不保存');
 }
});
console.log(JSON.stringify({passed,failures,scope:'C4_AUTOSAVE_TIMING_VM_SANDBOX_NO_BROWSER_NO_BACKEND_NO_NETWORK'}));
process.exitCode=failures?1:0
})().catch(e=>{console.error(e);process.exitCode=1})
