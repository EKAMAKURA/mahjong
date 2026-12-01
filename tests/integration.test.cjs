// 統合テスト: 模擬 RTDB（台帳の全ゲーム分の実ルール）に複数の端末をつなぐ（仕様 §7-5）
// 実行: node --experimental-eventsource --test tests/integration.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const F = require('../src/famnet.js');
const J = require('../src/judge.js');
const E = require('../src/engine.js');
const G = require('../src/game.js');
const { createMock } = require('./mock_rtdb.cjs');
const { combinedRules } = require(path.join(__dirname, '..', '..', 'ゲーム仕様書', 'tools', 'make_rules.cjs'));

const dict = J.buildDict(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'words.json'), 'utf8')));
const PASS = 'mahjong試験の合言葉-0123456789';
let mock, base, fk, NOW = 1_000_000;
function seeded(seed) { let x = seed >>> 0; return () => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return x / 4294967296; }; }

test.before(async () => {
  fk = await F.familyKey(PASS);
  mock = createMock(combinedRules(fk), { clock: () => NOW });
  base = 'http://127.0.0.1:' + (await mock.listen());
});
test.after(() => mock.close());

const server = () => { const t = mock.tree(); return (t && t[fk] && t[fk][G.ID]) || {}; };
let opened = [];
function client(pid, name) {
  const db = new F.DbClient(base, fk + '/' + G.ID);
  db.listen(() => {}, () => {});
  const c = { pid, name, db };
  opened.push(c);
  return c;
}
async function waitFor(fn, label, ms = 4000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 5)); }
  throw new Error('timeout: ' + label);
}
test.afterEach(async () => {
  for (const c of opened) c.db.close();
  opened = [];
  const tmp = new F.DbClient(base, fk + '/' + G.ID);
  const s = server();
  await tmp.remove('current');
  for (const tid of Object.keys(s.tables || {})) await tmp.remove('tables/' + tid);
  for (const pid of Object.keys(s.presence || {})) await tmp.remove('presence/' + pid);
  for (const k of Object.keys(s.hall || {})) await tmp.remove('hall/' + k);
  await tmp.remove('settings');
});
async function join(cs) {
  for (const c of cs) await G.Actions.presence(c.db, c.pid, c.name);
  await waitFor(() => cs.every((c) => c.db.ready), 'ready');
  return F.onlinePlayers(server(), NOW, 0).filter((p) => cs.some((c) => c.pid === p.pid));
}
const view = (c) => G.derive(c.db.tree, dict, NOW);
const sig = (tree) => { const v = G.derive(tree, dict, NOW); return v.st ? JSON.stringify([v.table.id, v.st.phase, v.st.k, v.st.n, v.st.points, v.st.voted, Object.values(v.table.log).map((l) => l.length)]) : String(tree && tree.current); };
const synced = (cs) => waitFor(() => cs.every((c) => sig(c.db.tree) === sig(server())), '同期');
const byPid = (cs, pid) => cs.find((c) => c.pid === pid);
const act = (c, table, st, a) => G.Actions.act(c.db, table.id, st.k, (table.log[st.k] || []).length, Object.assign({ p: c.pid, f: st.mark }, a));
/** 時間切れを当番として書く */
async function runDuty(c) {
  const { table, st } = view(c);
  const d = G.duty(c.db.tree, table, st, NOW);
  if (d && d.kind === 'to') return G.Actions.act(c.db, table.id, d.k, d.i, { p: c.pid, k: 'to', f: d.f });
  if (d && d.kind === 'hall') return G.Actions.writeHall(c.db, table.id, d.k, G.hallEntry(table, st, d.k));
  return null;
}

/**
 * 1ゲーム通し。各局: 親が1枚捨てる → 次の人がロン → 8文字の形で宣言 → 全員「あり」→ 点数 → つぎの局へ。
 * 最後の局だけツモあがり（宣言の時間切れ＝おまかせ、または取り消し）
 */
async function playThrough(cs) {
  for (let guard = 0; guard < 2000; guard++) {
    await synced(cs);
    const { table, st } = view(cs[0]);
    if (st.phase === 'final') return { table, st };
    const me = byPid(cs, st.players[st.turn]);
    const last = st.k === st.players.length - 1;
    if (st.phase === 'turn') {
      const can = last && !st.noWin && J.best(dict, st.family, st.hands[me.pid].concat([st.drawn]).map((x) => J.TILES[x]), {});
      if (can) await act(me, table, st, { k: 'win' });
      else await act(me, table, st, { k: 'disc', tile: st.drawn });
    } else if (st.phase === 'ron') {
      const nx = byPid(cs, st.players[(st.turn + 1) % st.players.length]);
      if (!last && !st.rons.length) { await act(nx, table, st, { k: 'ron' }); continue; }
      NOW = st.deadline; // 受付の3秒がたつ
    } else if (st.phase === 'declare') {
      const w = byPid(cs, st.win.p);
      if (st.win.kind === 'tsumo') { NOW = st.deadline + G.TO_GRACE; await runDuty(cs[1]); continue; }
      const order = st.win.hand8.slice();
      const wild = {}; for (const id of order) if (J.TILES[id] === '*') wild[id] = 'あ';
      await act(w, table, st, { k: 'decl', decl: { order, shape: [8], wild, claims: { hitokoto: true } } });
    } else if (st.phase === 'vote') {
      await Promise.all(cs.filter((c) => c.pid !== st.win.p).map((c) => {
        const items = {}; for (const it of st.win.items) items[it] = true;
        return G.Actions.vote(c.db, table.id, st.k, st.n, c.pid, items);
      }));
    } else if (st.phase === 'score') {
      if (!st.result.draw) await G.Actions.hallVote(cs[0].db, table.id, st.k, cs[0].pid === st.result.p ? cs[1].pid : cs[0].pid).catch(() => {});
      await G.Actions.stamp(cs[0].db, table.id, st.k, cs[0].pid, 0, 1);
      NOW += 1000;
      await act(cs[cs.length - 1], table, st, { k: 'next' });
    }
    NOW += 500;
  }
  throw new Error('終わらない');
}

for (const n of [2, 5]) {
  test(n + '人で1ゲーム通し（全員同じ状態・点の合計は罰の分だけ減る・局の親が回る）', async () => {
    const cs = Array.from({ length: n }, (_, i) => client('p' + i, 'ひと' + i));
    const online = await join(cs);
    await G.Actions.setFamily(cs[0].db, ['たろう', 'じろう']);
    await waitFor(() => server().settings, 'settings');
    await waitFor(() => cs.every((c) => c.db.tree && c.db.tree.settings), 'settings 同期');
    const tid = await G.Actions.start(cs[1].db, cs[1].db.tree, online, 'p1', seeded(n), NOW);
    assert.ok(tid);
    await synced(cs);
    let v = view(cs[0]);
    assert.equal(v.table.meta.players[0], 'p1', '押した人が第1局の親');
    assert.deepEqual(v.st.family, ['たろう', 'しろう']);
    const { st } = await playThrough(cs);
    assert.equal(st.results.length, n);
    assert.equal(st.results.filter((r) => r.kind === 'ron').length, n - 1, '最後以外の局はロン（投票で成立）');
    assert.ok(st.results.slice(0, n - 1).every((r) => r.items.includes('hitokoto') && r.yaku.includes('hitokoto')));
    assert.deepEqual(st.results.slice(0, n - 1).map((r) => r.from), st.players.slice(0, n - 1), '第k局の親は席k');
    const pen = st.events.filter((e) => e.kind === 'cancel').reduce((a, e) => a + e.pen, 0);
    assert.equal(Object.values(st.points).reduce((a, b) => a + b, 0), 100 * n - pen);
    for (const c of cs) assert.equal(sig(c.db.tree), sig(server()), c.pid + ' も同じ');
    // 殿堂（押した数×2 ≥ 押せる人数 のときだけ当番が書く）
    const made = st.results.filter((r) => !r.draw && E.hallStatus(st, r.k, (G.parseTable(tid, server().tables[tid]).hallVotes[r.k]) || {}).made);
    for (let i = 0; i < 3; i++) await runDuty(cs[0]);
    await waitFor(() => Object.keys(server().hall || {}).length === made.length, '殿堂 ' + made.length);
  });
}

test('取り合い: 同じ番号の記録は1人だけ・同時の「はじめる」は1つ', async () => {
  const cs = [client('a', 'はは'), client('b', 'ちち'), client('c', 'こ')];
  const online = await join(cs);
  const r = await Promise.all(cs.map((c, i) => G.Actions.start(c.db, c.db.tree, online, c.pid, seeded(i + 1), NOW)));
  assert.equal(r.filter(Boolean).length, 1);
  await synced(cs);
  const { table, st } = view(cs[0]);
  const ok = await Promise.all(cs.map((c) => G.Actions.act(c.db, table.id, 0, 0, { p: c.pid, k: 'to', f: st.mark })));
  assert.equal(ok.filter(Boolean).length, 1);
});

test('決まっていない場所・形の違う記録は拒否。中止後は書けない。片付け', async () => {
  const cs = [client('a', 'はは'), client('b', 'ちち')];
  const online = await join(cs);
  const tid = await G.Actions.start(cs[0].db, cs[0].db.tree, online, 'a', seeded(3), NOW);
  await synced(cs);
  const db = cs[0].db, T = 'tables/' + tid, Dn = F.DeniedError, now = { '.sv': 'timestamp' };
  await assert.rejects(db.put('junk', 1), Dn);
  await assert.rejects(db.put(T + '/junk', 1), Dn);
  await assert.rejects(db.put(T + '/meta/seeds/0', 5), Dn, 'meta は書き換えられない');
  await assert.rejects(db.put(T + '/log/5/a0', { p: 'a', k: 'to', f: 'x', t: now }), Dn, '局は 0〜4');
  await assert.rejects(db.put(T + '/log/0/b0', { p: 'a', k: 'to', f: 'x', t: now }), Dn, 'a 番号');
  await assert.rejects(db.put(T + '/log/0/a0', { p: 'a', k: 'skip', f: 'x', t: now }), Dn, '種類');
  await assert.rejects(db.put(T + '/log/0/a0', { p: 'a', k: 'to', f: 'x', t: 5 }), Dn, '時刻のごまかし');
  await assert.rejects(db.put(T + '/log/0/a0', { p: 'a', k: 'disc', f: 'x', t: now, tile: 234 }), Dn, '牌の番号');
  await assert.rejects(db.put(T + '/log/0/a0', { p: 'a', k: 'to', f: 'x', t: now, junk: 1 }), Dn, '余計な子');
  const d = { order: [0, 1, 2, 3, 4, 5, 6, 7], shape: [8] };
  await assert.rejects(db.put(T + '/log/0/a0', { p: 'a', k: 'decl', f: 'x', t: now, decl: Object.assign({}, d, { order: [0, 1, 2] }) }), Dn, '8枚ない');
  await assert.rejects(db.put(T + '/log/0/a0', { p: 'a', k: 'decl', f: 'x', t: now, decl: Object.assign({}, d, { shape: [9] }) }), Dn, '形');
  await assert.rejects(db.put(T + '/log/0/a0', { p: 'a', k: 'decl', f: 'x', t: now, decl: Object.assign({}, d, { claims: { junk: true } }) }), Dn, '申告の種類');
  await assert.rejects(db.put(T + '/log/0/a0', { p: 'a', k: 'decl', f: 'x', t: now, decl: Object.assign({}, d, { wild: { x: 'あ' } }) }), Dn, 'オールマイティのキー');
  await assert.rejects(db.put(T + '/votes/0/1/b', { items: { w9: true }, t: now }), Dn, '投票の項目');
  await assert.rejects(db.put(T + '/votes/0/1/b', { items: { w0: 'yes' }, t: now }), Dn, '真偽値');
  await assert.rejects(db.put(T + '/stamps/0/b/30', { s: 1, t: now }), Dn, 'スタンプの番号');
  await assert.rejects(db.put(T + '/stamps/0/b/0', { s: 6, t: now }), Dn, 'スタンプの種類');
  await assert.rejects(db.put('settings', { family: ['あ'], junk: 1 }), Dn);
  await assert.rejects(db.put('settings', { family: Array.from({ length: 21 }, (_, i) => 'な' + i) }), Dn, '20人まで');
  await assert.rejects(db.put('tables/zzz/meta', { players: ['a', 'b'], names: {}, host: 'a', seeds: [1], ver: 1, createdAt: now }), Dn, '種の数＝人数');
  // 正しい記録は通る
  const st = view(cs[0]).st;
  assert.equal(await G.Actions.act(db, tid, 0, 0, { p: 'a', k: 'decl', f: st.mark, decl: Object.assign({}, d, { wild: { 5: 'あ' }, kana: { 1: 'が' }, claims: { isshoku: 'たべもの', shimo: true } }) }), true);
  // 中止
  assert.equal(await G.Actions.abort(db, tid), true);
  await assert.rejects(db.put(T + '/log/0/a1', { p: 'a', k: 'to', f: 'x', t: now }), Dn);
});

test('もう一度・待合室: after は1人だけ。止まった after は8秒後に当番が待合室へ', async () => {
  const cs = [client('a', 'はは'), client('b', 'ちち')];
  const online = await join(cs);
  const tid = await G.Actions.start(cs[0].db, cs[0].db.tree, online, 'a', seeded(4), NOW);
  await synced(cs);
  const r = await Promise.all(cs.map((c) => G.Actions.after(c.db, c.db.tree, tid, 'again', c.pid, online, seeded(9), NOW)));
  assert.equal(r.filter(Boolean).length, 1);
  await synced(cs);
  const tid2 = server().current;
  assert.ok(tid2 && tid2 !== tid);
  // 止まった after（after だけ書けて current を消す前に落ちた場合）→ 8秒後に当番が片付ける
  await cs[0].db.put('tables/' + tid2 + '/after', { k: 'lobby', by: 'a', t: F.SERVER_TIME });
  await waitFor(() => view(cs[1]).table && view(cs[1]).table.after, 'after 同期');
  const { table, st } = view(cs[1]);
  assert.equal(G.duty(cs[1].db.tree, table, st, table.after.t + G.AFTER_STALL - 1), null);
  assert.deepEqual(G.duty(cs[1].db.tree, table, st, table.after.t + G.AFTER_STALL), { kind: 'cleanup' });
  assert.equal(await G.Actions.cleanup(cs[1].db, tid2), true);
  await waitFor(() => !server().current, '待合室へ');
});

test('殿堂: current でないゲームには書けない・消せる', async () => {
  const cs = [client('a', 'はは'), client('b', 'ちち')];
  const online = await join(cs);
  const tid = await G.Actions.start(cs[0].db, cs[0].db.tree, online, 'a', seeded(5), NOW);
  await synced(cs);
  const entry = { tid, k: 0, words: 'くさい おとうさん', name: 'はは', by: 'a', yaku: 'ひとこと', points: 4, votes: 1, t: F.SERVER_TIME };
  await assert.rejects(cs[0].db.put('hall/zzzz_0', Object.assign({}, entry, { tid: 'zzzz' })), F.DeniedError);
  assert.equal(await G.Actions.writeHall(cs[0].db, tid, 0, entry), true);
  assert.equal(await G.Actions.writeHall(cs[1].db, tid, 0, entry), false, '2回目は書けない');
  await G.Actions.removeHall(cs[0].db, tid + '_0');
  await waitFor(() => !server().hall, '消えた');
  assert.equal(await G.Actions.writeHall(cs[1].db, tid, 0, entry), true, 'hall は消したので書けるが…');
  assert.ok(server().tables[tid].hallMade[0], '印は残る（当番は印を見て書き直さない）');
});

test('時間制限なし（U6）: 設定が meta に写り、締め切りが無い・当番は to を書かない・家族の名前は残る', async () => {
  const cs = [client('a', 'はは'), client('b', 'ちち')];
  const online = await join(cs);
  await G.Actions.setFamily(cs[0].db, ['たろう'], null);
  await waitFor(() => server().settings && server().settings.family, 'family');
  await G.Actions.setSettings(cs[0].db, server().settings, { untimed: true });
  await waitFor(() => server().settings && server().settings.untimed === true, 'untimed');
  assert.deepEqual(G.cleanFamily(server().settings.family), ['たろう'], '家族の名前は残る');
  await waitFor(() => cs.every((c) => c.db.tree && c.db.tree.settings && c.db.tree.settings.untimed), 'settings 同期');
  const tid = await G.Actions.start(cs[0].db, cs[0].db.tree, online, 'a', seeded(8), NOW);
  await synced(cs);
  const { table, st } = view(cs[0]);
  assert.equal(table.meta.untimed, true); assert.equal(st.deadline, null);
  assert.equal(G.duty(cs[0].db.tree, table, st, NOW + 10 ** 9), null, '当番は書かない');
  await G.Actions.setSettings(cs[0].db, server().settings, { untimed: false });
  await waitFor(() => server().settings && !server().settings.untimed, 'untimed を戻す');
  assert.ok(tid);
});
