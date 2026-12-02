/* smoke34：多实例并发保存不丢数据（记录莫名减少的根因回归测试）
   场景：手机浏览器标签 + PWA 窗口（或两个标签页）同时开着同一站点，
        两边内存各持一份快照，后保存的会覆盖先保存的。
   验证：
   1) 磁盘被其他实例写入新记录后，本页 dbSave 会先合并再写 → 记录不丢
   2) syncFromDisk 在磁盘修订号更新时重载内存数据
   3) 修订号 _rev 单调递增
   4) 无冲突时不做多余合并（不产生重复记录） */
const fs = require('fs');
let JSDOM;
try { JSDOM = require('jsdom').JSDOM; } catch (e) { JSDOM = require('C:/Users/Administrator/.workbuddy/binaries/node/workspace/node_modules/jsdom').JSDOM; }

const root = __dirname + '/..';
const dom = new JSDOM('<!DOCTYPE html><body><div id="modalRoot"></div><div id="toastRoot"></div><div id="main"></div><nav id="sidenav"></nav><div id="navMask"></div><select id="globalCat"></select></body>',
  { runScripts: 'outside-only', url: 'https://little-fish-ccc.github.io/catcare/' });
const w = dom.window;
global.window = w; global.document = w.document; global.navigator = w.navigator;
['document', 'window', 'navigator', 'HTMLElement', 'Node', 'getComputedStyle', 'customElements', 'location', 'history', 'Blob', 'URL', 'localStorage'].forEach(k => { try { global[k] = w[k]; } catch (e) {} });
const _dae = w.document.addEventListener.bind(w.document);
w.document.addEventListener = function (type, fn, opts) { if (type === 'DOMContentLoaded' || type === 'readystatechange') return _dae; return _dae(type, fn, opts); };

let pass = 0, fail = 0;
function ok(c, m) { if (c) { pass++; console.log('✓ ' + m); } else { fail++; console.log('✗ ' + m); } }

const bundle = fs.readFileSync(root + '/js/core.js', 'utf8') + '\n' + fs.readFileSync(root + '/js/schemas.js', 'utf8') + '\n' + fs.readFileSync(root + '/js/pages.js', 'utf8') + '\n' + fs.readFileSync(root + '/js/stats.js', 'utf8') + '\n' + fs.readFileSync(root + '/js/main.js', 'utf8');
/* DB 会被 syncFromDisk 整体替换，必须用 getter 取最新引用，否则读到旧快照
   （getter 必须与 bundle 在同一次 eval 内定义，否则访问不到 bundle 作用域的 let DB） */
w.eval(bundle + '\n;window.__dbSave=dbSave;window.__syncFromDisk=syncFromDisk;window.__mergeDiskIntoMem=mergeDiskIntoMem;window.__KEY=DB_KEY;window.__TABLES=DB_TABLES;window.__today=today;'
  + 'Object.defineProperty(window,"__DB",{get:function(){return DB;},configurable:true});');
const getDB = () => w.__DB;
const KEY = w.__KEY, td = w.__today();

getDB().cats.push({ id: 'c1', name: '咪咪' });
getDB().settings.selectedCat = 'c1';
getDB().foods.push({ id: 'f1', name: '鸡肉罐', category: '主食罐', kcal: 100, water: 80, protein: 10, fat: 5, phos: 100 });

const mkFeed = (id, time) => ({ id, catId: 'c1', date: td, time, foodId: 'f1', foodName: '鸡肉罐', grams: 50 });

/* 1. 本页写入 2 条 → 落盘 */
getDB().feedings.push(mkFeed('a1', '08:00'), mkFeed('a2', '12:00'));
w.__dbSave();
let disk = JSON.parse(w.localStorage.getItem(KEY));
ok(disk.feedings.length === 2, `本页保存 2 条（磁盘=${disk.feedings.length}）`);
ok((disk._rev || 0) === 1, `修订号从 0 增到 1（当前=${disk._rev}）`);

/* 2. 模拟「另一个实例」（PWA 窗口）也写了 2 条：直接改磁盘 + rev+1 */
disk.feedings.push(mkFeed('b1', '15:00'), mkFeed('b2', '19:00'));
disk._rev = (disk._rev || 0) + 1;
w.localStorage.setItem(KEY, JSON.stringify(disk));

/* 3. 本页此时内存只有 a1/a2（旧快照），再加 1 条并保存
      —— 修复前这里会把 b1/b2 直接抹掉，磁盘只剩 3 条 */
getDB().feedings.push(mkFeed("a3", "21:00"));
w.__dbSave();
disk = JSON.parse(w.localStorage.getItem(KEY));
const ids = disk.feedings.map(r => r.id).sort();
ok(disk.feedings.length === 5, `合并保存后磁盘共 5 条（实际=${disk.feedings.length}）`);
ok(['a1', 'a2', 'a3', 'b1', 'b2'].every(id => ids.indexOf(id) >= 0), '两个实例的记录全部保留（无覆盖丢失）');
ok(new Set(ids).size === ids.length, '合并后无重复记录');
ok((disk._rev || 0) === 3, `修订号继续递增到 3（当前=${disk._rev}）`);

/* 4. syncFromDisk：磁盘更新时重载内存 */
const disk2 = JSON.parse(w.localStorage.getItem(KEY));
disk2.feedings.push(mkFeed('c1', '23:00'));
disk2._rev = (disk2._rev || 0) + 1;
w.localStorage.setItem(KEY, JSON.stringify(disk2));
const synced = w.__syncFromDisk();
ok(synced === true, 'syncFromDisk 检测到磁盘更新并重载');
ok(w.__DB.feedings.length === 6, `重载后内存为 6 条（实际=${w.__DB.feedings.length}）`);
ok(w.__DB._rev === disk2._rev, `内存修订号与磁盘一致（${w.__DB._rev}）`);

/* 5. 无新变更时 syncFromDisk 不重复重载（避免无谓重渲染） */
ok(w.__syncFromDisk() === false, '磁盘无更新时 syncFromDisk 返回 false');

/* 6. 无冲突的普通保存：不产生重复 */
const before = w.__DB.feedings.length;
w.__DB.feedings.push(mkFeed('d1', '07:00'));
w.__dbSave();
disk = JSON.parse(w.localStorage.getItem(KEY));
ok(disk.feedings.length === before + 1, `无冲突保存只加 1 条（${before} → ${disk.feedings.length}）`);
ok(new Set(disk.feedings.map(r => r.id)).size === disk.feedings.length, '无冲突保存后仍无重复');

/* 7. 其他数据表同样受保护（以 water 为例） */
w.__DB.water.push({ id: 'w1', catId: 'c1', date: td, amount: 100 });
w.__dbSave();
const disk3 = JSON.parse(w.localStorage.getItem(KEY));
disk3.water.push({ id: 'w2', catId: 'c1', date: td, amount: 50 });
disk3._rev = (disk3._rev || 0) + 1;
w.localStorage.setItem(KEY, JSON.stringify(disk3));
w.__DB.water.push({ id: 'w3', catId: 'c1', date: td, amount: 30 });
w.__dbSave();
const disk4 = JSON.parse(w.localStorage.getItem(KEY));
ok(disk4.water.length === 3, `饮水表同样合并保留（磁盘=${disk4.water.length}）`);

/* 8. 磁盘数据损坏时不崩溃（直接覆盖写） */
w.localStorage.setItem(KEY, 'not-a-json{{{');
let threw = false;
try { w.__dbSave(); } catch (e) { threw = true; }
ok(!threw, '磁盘数据损坏时保存不抛错（降级覆盖写）');

console.log(`\nsmoke34: ${pass}/${pass + fail} 通过${fail ? '（失败 ' + fail + '）' : ''}`);
process.exit(fail ? 1 : 0);
