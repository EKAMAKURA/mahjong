// 画面コードの通し試験（ブラウザ無しで実行するため、最小限の DOM 代役を使う。仕様 §7-6）
// public/index.html の script をそのまま 3 人分の独立した環境で動かす。時計は本物の時刻（ロンの受付3秒は実際に待つ）。
// 早送りしたい所は、試験が記録を直接書く。DOM 代役は yeah の試験（tests/ui_smoke.test.cjs）と同じもの。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const F = require('../src/famnet.js');
const G = require('../src/game.js');
const J = require('../src/judge.js');
const { createMock } = require('./mock_rtdb.cjs');
const { combinedRules } = require(path.join(__dirname, '..', '..', 'ゲーム仕様書', 'tools', 'make_rules.cjs'));
const dict = J.buildDict(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'words.json'), 'utf8')));

// ---- DOM 代役 ----
class Text { constructor(t) { this.nodeType = 3; this.data = String(t); this.parent = null; } get textContent() { return this.data; } }
class El {
  constructor(tag) { this.nodeType = 1; this.tagName = tag.toUpperCase(); this.attrs = {}; this.children = []; this.parent = null; this.ls = {}; this.style = {}; this.value = ''; this.checked = false; this.disabled = false; this._cls = new Set(); }
  get className() { return [...this._cls].join(' '); }
  set className(v) { this._cls = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
  get classList() { const s = this._cls; return { toggle: (c, on) => (on ?? !s.has(c)) ? s.add(c) : s.delete(c), add: (c) => s.add(c), remove: (c) => s.delete(c), contains: (c) => s.has(c) }; }
  get id() { return this.attrs.id; }
  set id(v) { this.attrs.id = v; }
  set innerHTML(v) { this.children = []; this.html = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); }
  setAttribute(k, v) { if (k === 'value') this.value = v; else if (k === 'disabled') this.disabled = true; else if (k === 'class') this.className = v; this.attrs[k] = String(v); }
  get textContent() { return this.children.map((c) => c.textContent).join(''); }
  set textContent(v) { this.replaceChildren(new Text(v)); }
  append(...xs) { for (const x of xs) { const n = (x == null || typeof x !== 'object') ? new Text(String(x)) : x; n.parent = this; this.children.push(n); } }
  replaceChildren(...xs) { this.children = []; this.append(...xs); }
  addEventListener(t, f) { (this.ls[t] = this.ls[t] || []).push(f); }
  fire(t, ev) { for (const f of this.ls[t] || []) f(Object.assign({ type: t, target: this, preventDefault() {}, isComposing: false }, ev)); }
  all() { const out = []; const rec = (n) => { for (const c of n.children) if (c.nodeType === 1) { out.push(c); rec(c); } }; rec(this); return out; }
}
const isLocalUrl = (u) => { const h = new URL(String(u)).hostname; return h === '127.0.0.1' || h === 'localhost'; };
const localOnlyFetch = (u, o) => { if (!isLocalUrl(u)) throw new Error('試験で外部に接続しようとしました: ' + u); return globalThis.fetch(u, o); };
class LocalOnlyEventSource extends globalThis.EventSource {
  constructor(u, o) { if (!isLocalUrl(u)) throw new Error('試験で外部に接続しようとしました: ' + u); super(u, o); }
}
function makeEnv(origin, errors, label) {
  const store = new Map();
  const body = new El('body');
  const appEl = new El('div'); appEl.attrs.id = 'app';
  const toastEl = new El('div'); toastEl.attrs.id = 'toast';
  body.append(appEl, toastEl);
  const timers = [];
  const u = new URL(origin);
  const loc = { hash: u.hash, search: u.search, pathname: u.pathname, origin: u.origin, hostname: u.hostname, href: u.href, reload() {} };
  const ctx = {
    console: { log() {}, warn() {}, error: (...a) => errors.push(label + ': ' + a.map((x) => (x && x.stack) || x).join(' ')) },
    document: {
      createElement: (t) => new El(t), createTextNode: (t) => new Text(t),
      getElementById: (id) => body.all().find((e) => e.id === id) || null,
      addEventListener() {}, visibilityState: 'visible', body,
    },
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
    location: loc,
    history: { replaceState: () => { loc.hash = ''; } },
    navigator: {},
    confirm: () => true, prompt: () => {},
    setTimeout, clearTimeout,
    setInterval: (f, ms) => { const t = setInterval(f, ms); timers.push(t); return t; },
    URL, URLSearchParams, TextEncoder, TextDecoder, crypto: globalThis.crypto, atob, btoa, fetch: localOnlyFetch, EventSource: LocalOnlyEventSource,
    addEventListener() {},
  };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  return { ctx, appEl, toastEl, store, stop: () => timers.forEach(clearInterval) };
}

const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((x) => x[1]);
async function until(fn, label, ms = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 15)); }
  throw new Error('timeout: ' + label);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const btn = (env, re) => env.appEl.all().find((e) => e.tagName === 'BUTTON' && re.test(e.textContent) && !e.disabled && e.style.display !== 'none');
const has = (env, re) => re.test(env.appEl.textContent);
const noJunk = (users, where) => users.forEach((u) => assert.ok(!/null|undefined|NaN|\[object/.test(u.appEl.textContent), where + ': ' + u.name + ' の画面に null/undefined/NaN: ' + u.appEl.textContent.slice(0, 300)));
const typeIn = (el, v) => { el.value = v; el.fire('input'); };

test('画面: 3人で 入口→待合室（家族の名前）→対局（捨て・ロン）→宣言→投票→点数（殿堂入り）→…→最終結果→もう一度→中止、殿堂・遊び方', { timeout: 180000 }, async () => {
  const PASS = 'ui-mahjong-pass-0123456789';
  const fk = await F.familyKey(PASS);
  const mock = createMock(combinedRules(fk), { clock: () => Date.now() });
  const dbPort = await mock.listen();
  const db = encodeURIComponent('http://127.0.0.1:' + dbPort);
  const errors = [];
  const names = ['はは', 'ちち', 'むすめ'];
  const users = names.map((name) => {
    const env = makeEnv('http://127.0.0.1:8080/mahjong/?db=' + db + '&seed=7#' + encodeURIComponent(PASS), errors, name);
    env.name = name;
    for (const s of scripts) vm.runInContext(s, env.ctx, { filename: 'index.html' });
    return env;
  });
  const onUnhandled = (e) => errors.push('unhandled: ' + (e && e.stack || e));
  process.on('unhandledRejection', onUnhandled);
  const server = () => mock.tree()[fk][G.ID];
  const view = () => G.derive(server(), dict, Date.now());
  const pidOf = (u) => u.store.get('tu.pid');
  const userOf = (pid) => users.find((u) => pidOf(u) === pid);
  const REST = 'http://127.0.0.1:' + dbPort + '/' + fk + '/' + G.ID;
  /** 記録を試験から直接書く（p の人として） */
  async function write(a) {
    const { table, st } = view();
    const i = (table.log[st.k] || []).length;
    const r = await fetch(REST + '/tables/' + table.id + '/log/' + st.k + '/a' + i + '.json', { method: 'PUT', body: JSON.stringify(Object.assign({ f: st.mark, t: { '.sv': 'timestamp' } }, a)) });
    assert.equal(r.status, 200, '記録を書けた ' + JSON.stringify(a));
  }
  try {
    // 入口
    for (const [k, u] of users.entries()) {
      assert.ok(has(u, /ひらがな麻雀/) && has(u, /部屋に入る/), '入口');
      assert.ok(has(u, /JMdict/) && has(u, /EDRDG/), '入口に辞書の出典');
      typeIn(u.appEl.all().find((e) => e.tagName === 'INPUT'), u.name);
      u.appEl.all().filter((e) => e.tagName === 'BUTTON' && e.parent && e.parent.className === 'icons')[k].fire('click');
      btn(u, /部屋に入る/).fire('click');
    }
    await until(() => users.every((u) => btn(u, /はじめる（3人）/)), '待合室に3人');
    noJunk(users, '待合室');
    // 家族の名前: 「を」は登録できない → たろう を登録 → 全員に出る
    const famIn = users[0].appEl.all().find((e) => e.tagName === 'INPUT' && /家族の名前/.test(e.getAttribute('placeholder') || ''));
    typeIn(famIn, 'をさむ'); btn(users[0], /^登録$/).fire('click');
    await until(() => has(users[0], /牌に無い字/), '「を」は登録できない');
    typeIn(famIn, 'たろう'); btn(users[0], /^登録$/).fire('click');
    await until(() => users.every((u) => has(u, /たろう×/)), '家族の名前の共有');
    btn(users[1], /時間制限: あり/).fire('click');
    await until(() => users.every((u) => has(u, /時間制限: なし（ゆっくり）/) && has(u, /たろう×/)), '時間制限なしの共有（家族の名前は残る）');
    btn(users[1], /時間制限: なし/).fire('click');
    await until(() => users.every((u) => has(u, /時間制限: あり/) && has(u, /たろう×/)), '時間制限ありに戻す');
    btn(users[2], /はじめる（3人）/).fire('click');
    const t1 = await until(() => view().table, '開始');
    assert.equal(t1.meta.players[0], pidOf(users[2]), '押した人が第1局の親');
    assert.deepEqual(t1.meta.family, ['たろう']);
    await until(() => users.every((u) => has(u, /第1局/)), '対局の画面');
    noJunk(users, '対局');
    // 親が牌をタップ2回で捨てる
    let { st } = view();
    const dealer = userOf(st.players[0]);
    assert.ok(has(dealer, /あなたの番/));
    const drawn = st.drawn;
    const tileBtn = () => dealer.appEl.all().find((e) => e.tagName === 'BUTTON' && e.getAttribute('data-id') === String(drawn));
    tileBtn().fire('click');
    await until(() => tileBtn() && tileBtn().className.includes('sel'), '選択');
    tileBtn().fire('click');
    await until(() => view().st.phase === 'ron', '捨てた');
    // 次の人がロン → 3秒後に宣言の画面
    st = view().st;
    const nextU = userOf(st.players[1]);
    await until(() => btn(nextU, /^ロン$/), 'ロンのボタン');
    assert.ok(!btn(dealer, /^ロン$/), '捨てた人にはロンのボタンが無い');
    btn(nextU, /^ロン$/).fire('click');
    await until(() => view().st.rons.length === 1, 'ロンを書いた');
    await until(() => has(nextU, /言葉に分けよう/), '宣言の画面', 10000);
    await until(() => users.filter((u) => u !== nextU).every((u) => has(u, /ロン！/)), '他の人には宣言中');
    noJunk(users, '宣言');
    // 区切りを全部外して 8文字に、ひとこと にチェックして宣言
    for (let g = 0; g < 8; g++) { const on = nextU.appEl.all().find((e) => e.tagName === 'BUTTON' && e.className.includes('gap') && e.className.includes('on')); if (!on) break; on.fire('click'); }
    await until(() => has(nextU, /形 8/), '形 8');
    const chk = nextU.appEl.all().find((e) => e.tagName === 'INPUT' && e.getAttribute('type') === 'checkbox' && e.parent && /ひとこと/.test(e.parent.textContent));
    chk.checked = true; chk.fire('change');
    btn(nextU, /この形で宣言する/).fire('click');
    await until(() => view().st.phase === 'vote', '投票へ');
    // 投票: 2人とも全部「あり」
    const voters = users.filter((u) => u !== nextU);
    await until(() => voters.every((u) => btn(u, /^投票する$/)), '投票の画面');
    noJunk(users, '投票');
    for (const u of voters) {
      for (let g = 0; g < 8; g++) { const b = u.appEl.all().find((e) => e.tagName === 'BUTTON' && e.textContent === 'あり' && !e.className.includes('on')); if (!b) break; b.fire('click'); }
      btn(u, /^投票する$/).fire('click');
    }
    await until(() => view().st.phase === 'score', '点数発表');
    await until(() => users.every((u) => has(u, /点数発表/) && has(u, /合計/)), '点数発表の画面');
    noJunk(users, '点数発表');
    const r0 = view().st.result;
    assert.equal(r0.kind, 'ron'); assert.ok(r0.yaku.includes('hitokoto'));
    // 殿堂入り！（あがった人以外の2人中1人で決まる）→ 当番が殿堂に書く
    btn(voters[0], /殿堂入り！/).fire('click');
    await until(() => server().hall && Object.keys(server().hall).length === 1, '殿堂に書かれる');
    btn(dealer, /つぎの局へ/).fire('click');
    await until(() => view().st.k === 1, '第2局');
    // 第2局: 親がツモあがり → もどる
    st = view().st;
    const d2 = userOf(st.players[1]);
    await until(() => btn(d2, /^あがり$/), 'あがりボタン');
    btn(d2, /^あがり$/).fire('click');
    await until(() => has(d2, /言葉に分けよう/), '宣言の画面（ツモ）');
    btn(d2, /^もどる$/).fire('click');
    await until(() => view().st.phase === 'turn' && view().st.events.some((e) => e.kind === 'back'), 'もどった');
    // 以降は試験が直接書いて早送り: 親の捨て → 次の人のロン → 8文字で宣言 → 全員あり → 次へ
    for (let k = 1; k < 3; k++) {
      st = view().st;
      if (st.phase === 'turn') await write({ p: st.players[st.turn], k: 'disc', tile: st.drawn });
      st = view().st;
      const ronner = st.players[(st.turn + 1) % 3];
      await write({ p: ronner, k: 'ron' });
      await sleep(3100);
      st = view().st;
      assert.equal(st.phase, 'declare');
      const order = st.win.hand8.slice(); const wild = {}; for (const id of order) if (J.TILES[id] === '*') wild[id] = 'あ';
      await write({ p: ronner, k: 'decl', decl: { order, shape: [8], wild, claims: { hitokoto: true } } });
      st = view().st;
      if (st.phase === 'vote') {
        for (const p of st.players.filter((x) => x !== ronner)) {
          const items = {}; for (const it of st.win.items) items[it] = true;
          const r = await fetch(REST + '/tables/' + view().table.id + '/votes/' + st.k + '/' + st.n + '/' + p + '.json', { method: 'PUT', body: JSON.stringify({ items, t: { '.sv': 'timestamp' } }) });
          assert.equal(r.status, 200);
        }
      }
      await until(() => view().st.phase === 'score', '点数発表 ' + k);
      await write({ p: st.players[0], k: 'next' });
    }
    // 最終結果
    await until(() => users.every((u) => has(u, /最終結果/) && has(u, /各局のあがり/)), '最終結果');
    noJunk(users, '最終結果');
    // もう一度（2人同時でも1つ）
    const oldTid = view().table.id;
    btn(users[0], /^もう一度$/).fire('click');
    btn(users[1], /^もう一度$/).fire('click');
    await until(() => server().current && server().current !== oldTid, '2ゲーム目');
    await until(() => users.every((u) => has(u, /第1局/)), '2ゲーム目の画面');
    // 中止 → 待合室
    users[1].appEl.all().find((e) => e.tagName === 'BUTTON' && /ゲームを中止して待合室に戻す/.test(e.textContent)).fire('click');
    await until(() => users.every((u) => has(u, /あつまった人/)), '中止で待合室へ');
    // 殿堂のページ・遊び方
    btn(users[2], /^殿堂を見る$/).fire('click');
    await until(() => has(users[2], /新しい順/) && users[2].appEl.all().filter((e) => e.className === 'hallcard').length === 1, '殿堂に1つ');
    btn(users[2], /^めいげん王$/).fire('click');
    await until(() => has(users[2], /1件/), 'めいげん王');
    btn(users[2], /^もどる$/).fire('click');
    await until(() => btn(users[2], /^遊び方$/), '待合室に戻る');
    btn(users[2], /^遊び方$/).fire('click');
    await until(() => has(users[2], /使える言葉/) && has(users[2], /CC BY-SA/), '遊び方');
    noJunk(users, 'おしまい');
    await sleep(300);
    assert.deepEqual(errors, [], '実行時エラーが無い');
  } finally {
    process.off('unhandledRejection', onUnhandled);
    users.forEach((u) => { u.stop(); u.ctx.__closed = true; });
    mock.close();
  }
});

test('画面: DB の URL が届かなくても止まらず、つないでいます を出す', async () => {
  const errors = [];
  const env = makeEnv('http://127.0.0.1:8080/mahjong/?db=' + encodeURIComponent('http://127.0.0.1:1') + '#' + encodeURIComponent('ui-mahjong-pass-0123456789'), errors, 'x');
  env.store.set('tu.name', 'ばば');
  for (const s of scripts) vm.runInContext(s, env.ctx, { filename: 'index.html' });
  await until(() => has(env, /つないでいます/), 'つないでいます');
  env.stop();
});
