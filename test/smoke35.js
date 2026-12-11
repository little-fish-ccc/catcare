/* smoke35：食物类别「生骨肉」统一改名「熟自制」
   验证：
   1) 类别选项（FOOD_CATS / schemas 下拉 / 统计分类）里不再有「生骨肉」，改为「熟自制」
   2) 已录入食物数据库的历史记录（category='生骨肉'）经 migrateData 后变为「熟自制」并落盘
   3) migrateData 幂等：重复执行不再重复改动、不产生脏数据
   4) 「骨骼含量」字段的显示条件跟随新类别名
   5) 按类别统计不再分裂成两类 */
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
w.eval(bundle + '\n;window.__migrate=migrateData;window.__dbSave=dbSave;window.__KEY=DB_KEY;window.__FOOD_CATS=FOOD_CATS;window.__ENT=ENTITIES;window.__feedTotalsByCategory=feedTotalsByCategory;'
  + 'Object.defineProperty(window,"__DB",{get:function(){return DB;},configurable:true});');
const getDB = () => w.__DB, KEY = w.__KEY;

/* 1. 选项与统计分类 */
ok(w.__FOOD_CATS.includes('熟自制'), 'FOOD_CATS 含「熟自制」');
ok(!w.__FOOD_CATS.includes('生骨肉'), 'FOOD_CATS 已无「生骨肉」');
const catOpts = w.__ENT.food.fields.find(f => f.k === "category").opts;
ok(catOpts.includes('熟自制'), '食物表单类别下拉含「熟自制」');
ok(!catOpts.includes('生骨肉'), '食物表单类别下拉已无「生骨肉」');

/* 2. 历史数据迁移 */
const foods = getDB().foods;
foods.push(
  { id: 'x1', name: '自制生骨肉泥', category: '生骨肉', kcal: 120 },
  { id: 'x2', name: '生骨肉块', category: '生骨肉', kcal: 110 },
  { id: 'x3', name: '鸡肉罐', category: '主食罐', kcal: 100 }
);
const n = w.__migrate();
ok(n === 2, `迁移命中 2 条历史「生骨肉」记录（实际 ${n}）`);
ok(getDB().foods.filter(f => f.category === '熟自制').length === 2, '两条记录的类别已改为「熟自制」');
ok(getDB().foods.every(f => f.category !== '生骨肉'), '库里不再有「生骨肉」类别');
ok(getDB().foods.find(f => f.id === 'x3').category === '主食罐', '其他类别不受影响');

/* 3. 已落盘 */
const disk = JSON.parse(w.localStorage.getItem(KEY));
ok(disk.foods.filter(f => f.category === '熟自制').length === 2, '迁移结果已写入本地存储（刷新后不丢）');
ok(disk.foods.every(f => f.category !== '生骨肉'), '本地存储里也无「生骨肉」');

/* 4. 幂等 */
const n2 = w.__migrate();
ok(n2 === 0, '重复执行不再改动（幂等）');
ok(getDB().foods.length === 3, '重复执行未新增/删除记录');

/* 5. 骨骼含量字段跟随新类别 */
const boneField = w.__ENT.food.fields.find(f => f.k === "bone");
ok(boneField.show({ category: '熟自制' }) === true, '「熟自制」显示骨骼含量字段');
ok(boneField.show({ category: '主食罐' }) === false, '其他类别不显示骨骼含量字段');

/* 6. 按类别统计不分裂 */
getDB().feedings.push(
  { id: 'fd1', catId: 'c1', date: '2026-12-11', time: '08:00', foodId: 'x1', grams: 50 },
  { id: 'fd2', catId: 'c1', date: '2026-12-11', time: '18:00', foodId: 'x2', grams: 30 }
);
const byCat = w.__feedTotalsByCategory(getDB().feedings);
const sr = byCat.filter(c => c.category === '熟自制');
ok(sr.length === 1, '统计中「熟自制」只有一组（未分裂）');
ok(sr.length === 1 && Math.abs(sr[0].grams - 80) < 1e-6, `熟自制合计 80g（实际 ${sr[0] ? sr[0].grams : 'N/A'}）`);

/* 7. 源码里不再有旧类别名残留（迁移函数内部必须保留旧值用于匹配，属例外） */
const srcAll = ['core.js', 'schemas.js', 'pages.js', 'stats.js', 'main.js']
  .map(f => fs.readFileSync(root + '/js/' + f, 'utf8')).join('\n');
ok(/function migrateData\(\)[\s\S]*?'生骨肉'/.test(srcAll), '迁移函数保留旧值匹配');
const srcNoMig = srcAll.replace(/function migrateData\(\)[\s\S]*?\n}/, '');
ok(!/生骨肉/.test(srcNoMig), '迁移函数之外的业务源码无「生骨肉」残留');

/* 8. 食物卡片布局防退化（窄屏按钮不能压成竖排） */
const cssTxt = require('fs').readFileSync(root + '/style.css', 'utf8');
ok(/\.food-card\{[^}]*flex-wrap:wrap/.test(cssTxt), '食物卡片允许换行');
ok(/\.rec-actions \.btn\{[^}]*white-space:nowrap/.test(cssTxt), '操作按钮文字不换行');
ok(/@media\(max-width:560px\)\{[\s\S]{0,300}\.food-card>\.rec-actions\{[^}]*flex:1 1 100%/.test(cssTxt), '窄屏下食物卡片按钮独占整行');
ok(/class="card food-card"/.test(fs.readFileSync(root + '/js/pages.js', 'utf8')), '食物列表使用 food-card 类');

console.log(`\nsmoke35: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
