// 再生（仕様 §2〜§4・§9、受け入れ基準 §7-4 と §9.9 の追加分）
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const J = require('../src/judge.js');
const E = require('../src/engine.js');
const D = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'words.json'), 'utf8'));
const dict = J.buildDict(D);
const T0 = 1000000;
const L = (ids) => ids.map((i) => J.TILES[i]);

const metaOf = (n, seeds, extra) => Object.assign({ players: ['p0', 'p1', 'p2', 'p3', 'p4'].slice(0, n), names: {}, seeds, family: [], createdAt: T0, ver: 1 }, extra || {});
/** 記録の入れ物。add(k, rec) で log/k/a{i} に足す */
function recOf() {
  const rec = { log: {}, votes: {} };
  rec.add = (k, a) => { (rec.log[k] = rec.log[k] || []).push(a); return a; };
  rec.vote = (k, n, p, items, t) => { ((rec.votes[k] = rec.votes[k] || {})[n] = rec.votes[k][n] || {})[p] = { items, t }; };
  return rec;
}
const R = (meta, rec, now) => E.replay(meta, rec, dict, now);
/** 親（席0）の最初の8枚であがれる種（2人）を探す */
function findSeed(n, pred) {
  for (let s = 0; s < 6000; s++) {
    const d = E.dealRound(s, n, 0);
    const h8 = d.hands[0].concat([d.wall[d.drawPos]]);
    if (pred(h8, d)) return { seed: s, d, h8 };
  }
  throw new Error('種が見つからない');
}

test('山: 種で決まる・234枚の並べ替え・ドラ／裏ドラは末尾からでオールマイティを飛ばす・ツモに使える枚数', () => {
  const a = E.dealRound(7, 3, 1), b = E.dealRound(7, 3, 1);
  assert.deepEqual(a, b);
  assert.deepEqual(a.wall.slice().sort((x, y) => x - y), J.TILES.map((_, i) => i));
  assert.deepEqual(a.hands[1], a.wall.slice(0, 7), '親（席1）から配る');
  assert.deepEqual(a.hands[2], a.wall.slice(7, 14));
  assert.deepEqual(a.hands[0], a.wall.slice(14, 21));
  assert.equal(a.drawPos, 21);
  // 末尾からめくった牌はツモに使わない
  const tail = a.wall.slice(a.drawEnd);
  assert.notEqual(J.TILES[a.dora], '*'); assert.notEqual(J.TILES[a.ura], '*');
  assert.equal(tail[tail.length - 1 - tail.slice().reverse().findIndex((x) => J.TILES[x] !== '*')], a.dora);
  assert.ok(tail.includes(a.dora) && tail.includes(a.ura));
  assert.equal(tail.filter((x) => J.TILES[x] !== '*').length, 2, '末尾でめくった字の牌は2枚（ドラと裏ドラ）');
  // 末尾にオールマイティがある種で、飛ばしたものも使わない
  let s = 0; for (; s < 5000; s++) { const d = E.dealRound(s, 2, 0); if (J.TILES[d.wall[233]] === '*') break; }
  const d = E.dealRound(s, 2, 0);
  assert.equal(d.drawEnd <= 231, true); assert.notEqual(d.dora, d.wall[233]);
});

test('不正な meta は止める', () => {
  assert.ok(R(metaOf(1, [1]), recOf()).stopped);
  assert.ok(R(metaOf(2, [1]), recOf()).stopped, '種の数');
  assert.ok(R(Object.assign(metaOf(2, [1, 2]), { players: ['a', 'a'] }), recOf()).stopped);
  assert.ok(R(Object.assign(metaOf(5, [1, 2, 3, 4, 5]), { players: ['a', 'b', 'c', 'd', 'e', 'f'], seeds: [1, 2, 3, 4, 5, 6] }), recOf()).stopped, '6人');
  assert.equal(R(metaOf(2, [1, 2]), recOf()).stopped, null);
});

test('手番: 親の1手目は45秒・時間切れはツモ牌を捨てる・ロン受付3秒は記録なしで締まる・印違い／早すぎる to は無視', () => {
  const meta = metaOf(3, [11, 12, 13]), rec = recOf();
  let st = R(meta, rec);
  assert.equal(st.phase, 'turn'); assert.equal(st.turn, 0); assert.equal(st.deadline, T0 + 45000);
  const drawn = st.drawn;
  rec.add(0, { p: 'p1', k: 'to', f: st.mark, t: T0 + 44999 }); // 早すぎる
  rec.add(0, { p: 'p1', k: 'to', f: 'turn:0:9', t: T0 + 46000 }); // 印違い
  assert.equal(R(meta, rec).phase, 'turn');
  rec.add(0, { p: 'p1', k: 'to', f: st.mark, t: T0 + 46500 });
  st = R(meta, rec);
  assert.equal(st.phase, 'ron'); assert.equal(st.river[0].tile, drawn); assert.equal(st.river[0].p, 'p0');
  assert.equal(R(meta, rec, T0 + 46500 + 2999).phase, 'ron', '3秒たつまでは受付');
  st = R(meta, rec, T0 + 46500 + 3000);
  assert.equal(st.phase, 'turn'); assert.equal(st.turn, 1); assert.equal(st.start, T0 + 49500); assert.equal(st.deadline, T0 + 49500 + 20000, '2手目からは20秒');
  // 次の人の捨て（手牌から）。手番前の時刻は無効
  const t1 = st.hands.p1[0];
  rec.add(0, { p: 'p1', k: 'disc', f: st.mark, t: T0 + 49499, tile: t1 });
  rec.add(0, { p: 'p2', k: 'disc', f: st.mark, t: T0 + 50000, tile: st.hands.p2[0] }); // 手番でない
  rec.add(0, { p: 'p1', k: 'disc', f: st.mark, t: T0 + 50000, tile: t1 });
  st = R(meta, rec);
  assert.equal(st.phase, 'ron'); assert.equal(st.river.length, 2); assert.equal(st.river[1].tile, t1);
  assert.ok(!st.hands.p1.includes(t1)); assert.equal(st.hands.p1.length, 7);
  // 観戦者のロンは無視
  rec.add(0, { p: 'zz', k: 'ron', f: st.mark, t: T0 + 50100 });
  assert.deepEqual(R(meta, rec).rons, []);
  // 同じ記録なら同じ状態
  assert.deepEqual(R(meta, rec, T0 + 99999), R(meta, rec, T0 + 99999));
});

test('ロン: 3000 ちょうどは無効・同時ロンは捨てた人から近い人・宣言の開始は捨て＋3秒', () => {
  const meta = metaOf(4, [21, 22, 23, 24]), rec = recOf();
  let st = R(meta, rec);
  rec.add(0, { p: 'p0', k: 'disc', f: st.mark, t: T0 + 1000, tile: st.drawn });
  st = R(meta, rec);
  rec.add(0, { p: 'p1', k: 'ron', f: st.mark, t: T0 + 4000 }); // ちょうど3000: 無効
  assert.equal(R(meta, rec, T0 + 5000).phase, 'turn');
  rec.log[0].pop();
  rec.add(0, { p: 'p3', k: 'ron', f: st.mark, t: T0 + 1500 });
  rec.add(0, { p: 'p2', k: 'ron', f: st.mark, t: T0 + 3999 });
  st = R(meta, rec, T0 + 4000);
  assert.equal(st.phase, 'declare'); assert.equal(st.win.p, 'p2', 'p0 から見て p2 が p3 より近い'); assert.equal(st.start, T0 + 4000);
  assert.equal(st.win.kind, 'ron'); assert.equal(st.win.from, 'p0'); assert.equal(st.win.hand8.length, 8);
  assert.deepEqual(st.win.others, ['p3']);
});

test('ツモあがり: 宣言 → 点数（全員から）。いきなり。点の合計は変わらない', () => {
  const f = findSeed(3, (h8) => { const b = J.best(dict, [], L(h8), {}); return b && b.shape.key === '44'; });
  const meta = metaOf(3, [f.seed, 1, 2]), rec = recOf();
  let st = R(meta, rec);
  const h8 = st.hands.p0.concat([st.drawn]);
  assert.deepEqual(h8, f.h8);
  const b = J.best(dict, [], L(h8), { ikinari: true });
  rec.add(0, { p: 'p0', k: 'win', f: st.mark, t: T0 + 2000 });
  st = R(meta, rec);
  assert.equal(st.phase, 'declare'); assert.equal(st.win.ctx.ikinari, true);
  rec.add(0, { p: 'p0', k: 'decl', f: st.mark, t: T0 + 5000, decl: E.declOf(h8, b.words) });
  st = R(meta, rec);
  assert.equal(st.phase, 'score');
  assert.ok(st.result.yaku.includes('ikinari'));
  const tot = st.result.total;
  assert.equal(st.points.p0, 100 + 2 * tot); assert.equal(st.points.p1, 100 - tot); assert.equal(st.points.p2, 100 - tot);
  assert.equal(st.mark, 'score:0');
});

test('宣言の時間切れ: おまかせで確定。自動であがれない手は罰なしで取り消し、同じ人が捨てて続行（もう一度あがりは押せない）', () => {
  // あがれる手（2人）
  const f = findSeed(2, (h8) => !!J.best(dict, [], L(h8), {}));
  const meta = metaOf(2, [f.seed, 5]), rec = recOf();
  let st = R(meta, rec);
  rec.add(0, { p: 'p0', k: 'win', f: st.mark, t: T0 + 1000 });
  st = R(meta, rec);
  rec.add(0, { p: 'p1', k: 'to', f: st.mark, t: T0 + 1000 + 30000 });
  st = R(meta, rec);
  assert.equal(st.phase, 'score'); assert.equal(st.result.auto, true);
  assert.equal(st.result.words.join('').length, 8);
  // あがれない手
  const g = findSeed(2, (h8) => !J.best(dict, [], L(h8), {}));
  const meta2 = metaOf(2, [g.seed, 5]), rec2 = recOf();
  st = R(meta2, rec2);
  rec2.add(0, { p: 'p0', k: 'win', f: st.mark, t: T0 + 1000 });
  st = R(meta2, rec2);
  rec2.add(0, { p: 'p1', k: 'to', f: st.mark, t: T0 + 31000 });
  st = R(meta2, rec2);
  assert.equal(st.phase, 'turn'); assert.equal(st.turn, 0); assert.equal(st.points.p0, 100, '罰なし');
  assert.equal(st.noWin, true); assert.equal(st.deadline, T0 + 31000 + 20000);
  assert.equal(st.events[0].why, 'none');
  rec2.add(0, { p: 'p0', k: 'win', f: st.mark, t: T0 + 32000 });
  assert.equal(R(meta2, rec2).phase, 'turn', '取り消しの後はその手番であがれない');
});

test('投票: 辞書にない言葉は投票・不成立なら −2 で取り消し・同じ局の2回目の投票は別の場所（votes/k/n）', () => {
  const f = findSeed(3, (h8) => { const ws = [L(h8).slice(0, 4).join(''), L(h8).slice(4).join('')]; return !L(h8).includes('*') && ws.every((w) => J.wordStatus(dict, [], w) === 'vote'); });
  const meta = metaOf(3, [f.seed, 5, 6]), rec = recOf();
  let st = R(meta, rec);
  const h8 = st.hands.p0.concat([st.drawn]);
  rec.add(0, { p: 'p0', k: 'win', f: st.mark, t: T0 + 1000 });
  st = R(meta, rec);
  const decl = { order: h8, shape: [4, 4], wild: {} };
  // 不正な宣言は無視（手牌違い・形違い・オールマイティの字違い）
  rec.add(0, { p: 'p0', k: 'decl', f: st.mark, t: T0 + 1500, decl: { order: h8.slice(0, 7).concat([233 === h8[7] ? 0 : 233]), shape: [4, 4], wild: {} } });
  rec.add(0, { p: 'p0', k: 'decl', f: st.mark, t: T0 + 1600, decl: { order: h8, shape: [4, 2, 2], wild: {} } });
  rec.add(0, { p: 'p0', k: 'decl', f: st.mark, t: T0 + 1700, decl: { order: h8, shape: [4, 4], wild: { 1: 'あ' } } });
  rec.add(0, { p: 'p1', k: 'decl', f: st.mark, t: T0 + 1800, decl });
  assert.equal(R(meta, rec).phase, 'declare');
  const ws = [L(h8).slice(0, 4).join(''), L(h8).slice(4).join('')];
  rec.add(0, { p: 'p0', k: 'decl', f: st.mark, t: T0 + 2000, decl });
  st = R(meta, rec);
  assert.equal(st.phase, 'vote', ws.join('/')); assert.deepEqual(st.win.items, ['w0', 'w1']);
  const n1 = st.n;
  rec.vote(0, n1, 'p1', { w0: true, w1: false }, T0 + 2500);
  st = R(meta, rec);
  assert.equal(st.phase, 'vote'); assert.deepEqual(st.voted, { p1: true, p2: false });
  rec.vote(0, n1, 'p2', { w0: true, w1: false }, T0 + 2600);
  st = R(meta, rec);
  assert.equal(st.phase, 'turn', '全員の票で早締め → 取り消し'); assert.equal(st.points.p0, 98, '−2');
  assert.equal(st.start, T0 + 2600); assert.equal(st.events[0].why, 'word');
  // 取り消しの後、同じ人が捨てる → p1 の手番でツモあがり → 2回目の投票
  rec.add(0, { p: 'p0', k: 'disc', f: st.mark, t: T0 + 3000, tile: st.drawn });
  st = R(meta, rec, T0 + 6000);
  assert.equal(st.turn, 1);
  const h8b = st.hands.p1.concat([st.drawn]);
  rec.add(0, { p: 'p1', k: 'win', f: st.mark, t: T0 + 7000 });
  st = R(meta, rec, T0 + 7000);
  rec.add(0, { p: 'p1', k: 'decl', f: st.mark, t: T0 + 8000, decl: { order: h8b, shape: [8], wild: Object.fromEntries(h8b.filter((x) => J.TILES[x] === '*').map((x) => [x, 'あ'])) } });
  st = R(meta, rec, T0 + 8000);
  if (st.phase === 'vote') {
    assert.notEqual(st.n, n1, '別の番号');
    rec.vote(0, st.n, 'p0', { w0: true }, T0 + 8100);
    rec.vote(0, st.n, 'p2', { w0: false }, T0 + 8200);
    st = R(meta, rec);
    assert.equal(st.phase, 'score', 'あり1・なし1（2人中1人で半数）→ 成立'); assert.equal(st.result.p, 'p1');
  }
});

test('投票の時間切れ: 未投票は「なし」。役縛りの形で役が無く投票の項目も無ければ投票なしで −1', () => {
  // 3・3・2 で辞書の言葉だけ・自動の役なしの分け方がある手
  let found = null;
  for (let s = 0; s < 3000 && !found; s++) {
    const d = E.dealRound(s, 2, 0); const h8 = d.hands[0].concat([d.wall[d.drawPos]]);
    if (L(h8).includes('*')) continue;
    for (const ws of J.splits(dict, [], L(h8), [3, 3, 2], 20)) {
      if (J.autoYaku(ws, {}).length === 0) { found = { s, h8, ws }; break; }
    }
  }
  assert.ok(found);
  const meta = metaOf(2, [found.s, 9]), rec = recOf();
  let st = R(meta, rec);
  rec.add(0, { p: 'p0', k: 'win', f: st.mark, t: T0 + 1000 });
  st = R(meta, rec);
  rec.add(0, { p: 'p0', k: 'decl', f: st.mark, t: T0 + 2000, decl: E.declOf(found.h8, found.ws) });
  st = R(meta, rec);
  assert.equal(st.phase, 'turn'); assert.equal(st.points.p0, 99); assert.equal(st.events[0].why, 'bind');
  // 同じ手で「ひとこと」を申告 → 投票 → 未投票（なし）で −1
  const rec2 = recOf();
  st = R(meta, rec2);
  rec2.add(0, { p: 'p0', k: 'win', f: st.mark, t: T0 + 1000 });
  st = R(meta, rec2);
  rec2.add(0, { p: 'p0', k: 'decl', f: st.mark, t: T0 + 2000, decl: Object.assign(E.declOf(found.h8, found.ws), { claims: { hitokoto: true } }) });
  st = R(meta, rec2);
  assert.equal(st.phase, 'vote'); assert.deepEqual(st.win.items, ['hitokoto']);
  rec2.add(0, { p: 'p1', k: 'to', f: st.mark, t: T0 + 2000 + 9999 });
  assert.equal(R(meta, rec2).phase, 'vote');
  rec2.add(0, { p: 'p1', k: 'to', f: st.mark, t: T0 + 12000 });
  st = R(meta, rec2);
  assert.equal(st.phase, 'turn'); assert.equal(st.points.p0, 99);
  // 投票で成立なら 3・3・2＋ひとこと＝2点
  const rec3 = recOf();
  st = R(meta, rec3);
  rec3.add(0, { p: 'p0', k: 'win', f: st.mark, t: T0 + 1000 });
  st = R(meta, rec3);
  rec3.add(0, { p: 'p0', k: 'decl', f: st.mark, t: T0 + 2000, decl: Object.assign(E.declOf(found.h8, found.ws), { claims: { hitokoto: true } }) });
  st = R(meta, rec3);
  rec3.vote(0, st.n, 'p1', { hitokoto: true }, T0 + 3000);
  st = R(meta, rec3);
  assert.equal(st.phase, 'score'); assert.deepEqual(st.result.yaku.slice().sort(), ['hitokoto', 'ikinari']);
  assert.equal(st.result.total - st.result.doraN - st.result.uraN, 3, '3・3・2＋ひとこと＋いきなり（いきなりだけでは役縛りを満たさない）');
});

test('もどる: ツモなら同じ人の手番に戻る（20秒）・ロンなら捨てた人の次の人から', () => {
  const meta = metaOf(3, [31, 32, 33]), rec = recOf();
  let st = R(meta, rec);
  rec.add(0, { p: 'p0', k: 'win', f: st.mark, t: T0 + 1000 });
  st = R(meta, rec);
  rec.add(0, { p: 'p0', k: 'back', f: st.mark, t: T0 + 2000 });
  st = R(meta, rec);
  assert.equal(st.phase, 'turn'); assert.equal(st.turn, 0); assert.equal(st.deadline, T0 + 22000); assert.equal(st.noWin, false);
  rec.add(0, { p: 'p0', k: 'disc', f: st.mark, t: T0 + 3000, tile: st.drawn });
  st = R(meta, rec);
  rec.add(0, { p: 'p2', k: 'ron', f: st.mark, t: T0 + 3100 });
  st = R(meta, rec, T0 + 6000);
  assert.equal(st.phase, 'declare');
  rec.add(0, { p: 'p2', k: 'back', f: st.mark, t: T0 + 7000 });
  st = R(meta, rec);
  assert.equal(st.phase, 'turn'); assert.equal(st.turn, 1); assert.equal(st.start, T0 + 7000); assert.equal(st.river.length, 1, '捨て牌は列に残る');
});

test('リーチ: テンパイのときだけ有効・不正なら印だけ無視・以後はツモ牌しか捨てられない', () => {
  // 親の8枚から1枚捨ててテンパイになる種
  let f = null;
  for (let s = 0; s < 400 && !f; s++) {
    const d = E.dealRound(s, 2, 0); const h8 = d.hands[0].concat([d.wall[d.drawPos]]);
    for (const x of h8) { const rest = h8.filter((y) => y !== x); if (J.waits(dict, [], L(rest), {}).length) { f = { s, x, h8 }; break; } }
  }
  assert.ok(f);
  const meta = metaOf(2, [f.s, 3]), rec = recOf();
  let st = R(meta, rec);
  rec.add(0, { p: 'p0', k: 'disc', f: st.mark, t: T0 + 1000, tile: f.x, riichi: true });
  st = R(meta, rec, T0 + 4000);
  assert.ok(st.riichi.p0); assert.equal(st.river[0].riichi, true);
  rec.add(0, { p: 'p1', k: 'to', f: st.mark, t: T0 + 24000 });
  st = R(meta, rec, T0 + 27000);
  assert.equal(st.turn, 0);
  const other = st.hands.p0[0];
  rec.add(0, { p: 'p0', k: 'disc', f: st.mark, t: T0 + 28000, tile: other });
  assert.equal(R(meta, rec).phase, 'turn', 'リーチ後に手牌の牌は捨てられない');
  const dr = st.drawn;
  rec.add(0, { p: 'p0', k: 'disc', f: st.mark, t: T0 + 28100, tile: dr });
  st = R(meta, rec);
  assert.equal(st.phase, 'ron'); assert.equal(st.river[2].tile, dr);
  // テンパイでないリーチ
  let g = null;
  for (let s = 0; s < 400 && !g; s++) {
    const d = E.dealRound(s, 2, 0); const h8 = d.hands[0].concat([d.wall[d.drawPos]]);
    const x = h8[7]; if (!J.waits(dict, [], L(h8.slice(0, 7)), {}).length) g = { s, x };
  }
  const meta2 = metaOf(2, [g.s, 3]), rec2 = recOf();
  st = R(meta2, rec2);
  rec2.add(0, { p: 'p0', k: 'disc', f: st.mark, t: T0 + 1000, tile: g.x, riichi: true });
  st = R(meta2, rec2);
  assert.equal(st.phase, 'ron'); assert.equal(st.riichi.p0, undefined); assert.equal(st.river[0].riichi, false);
});

/** 時間切れだけで進める（duty の代わり）。最大 steps 回 */
function runTimeouts(meta, rec, steps, stopAt) {
  let st = R(meta, rec);
  for (let i = 0; i < steps; i++) {
    if (st.phase === 'final' || (stopAt && stopAt(st))) break;
    let t;
    if (st.phase === 'ron') { t = st.deadline; st = R(meta, rec, t); continue; }
    t = st.deadline;
    rec.add(st.k, { p: meta.players[0], k: 'to', f: st.mark, t });
    st = R(meta, rec, t);
  }
  return st;
}

test('流局: 山が尽きたら点の移動なしで点数発表（流局）→ 次の局 → … → 最終結果（全員が1回ずつ親）', () => {
  const meta = metaOf(2, [41, 42]), rec = recOf();
  const d0 = E.dealRound(41, 2, 0);
  const draws = d0.drawEnd - d0.drawPos;
  let st = runTimeouts(meta, rec, 2000, (s) => s.phase === 'score');
  assert.equal(st.phase, 'score'); assert.equal(st.result.draw, true); assert.equal(st.river.length, draws, 'ツモに使える枚数だけ捨てた');
  assert.deepEqual(st.points, { p0: 100, p1: 100 });
  rec.add(0, { p: 'p1', k: 'next', f: st.mark, t: st.start + 100 });
  st = R(meta, rec);
  assert.equal(st.k, 1); assert.equal(st.phase, 'turn'); assert.equal(st.turn, 1, '第2局の親は席1'); assert.equal(st.deadline, st.start + 45000);
  st = runTimeouts(meta, rec, 2000);
  assert.equal(st.phase, 'final'); assert.equal(st.results.length, 2);
  assert.deepEqual(st.standings.list.map((x) => x.place), [1, 1], '同点は同順位');
});

test('殿堂の判定: 押した数×2 ≥ あがった人以外の人数', () => {
  const st = { players: ['a', 'b', 'c', 'd', 'e'], results: [{ k: 0, p: 'a', draw: false }] };
  assert.equal(E.hallStatus(st, 0, { b: {}, c: {} }).made, true, '4人中2人');
  assert.equal(E.hallStatus(st, 0, { b: {} }).made, false);
  assert.equal(E.hallStatus(st, 0, { a: {}, b: {} }).made, false, '本人は数えない');
  const st2 = { players: ['a', 'b'], results: [{ k: 0, p: 'a', draw: false }] };
  assert.equal(E.hallStatus(st2, 0, { b: {} }).made, true, '2人なら1人');
  assert.equal(E.hallStatus(st2, 1, { b: {} }).made, false, 'あがりの無い局');
});

test('家族の名前: 牌の字に直し、「を」や9字以上は使わない・家族役が付く', () => {
  assert.deepEqual(E.familyTiles(['じろう', 'をばけ', 'たろう', 'あいうえおかきくけ', 'ジロウ']), ['しろう', 'たろう']);
});

test('一発: リーチの捨てから自分の次のツモまで（間のロンを含む）。その次の手番では付かない', () => {
  let f = null;
  for (let s = 0; s < 400 && !f; s++) {
    const d = E.dealRound(s, 2, 0); const h8 = d.hands[0].concat([d.wall[d.drawPos]]);
    for (const x of h8) { const rest = h8.filter((y) => y !== x); if (J.waits(dict, [], L(rest), {}, 1).length) { f = { s, x }; break; } }
  }
  const meta = metaOf(2, [f.s, 3]);
  const base = () => { const rec = recOf(); let st = R(meta, rec); rec.add(0, { p: 'p0', k: 'disc', f: st.mark, t: T0 + 1000, tile: f.x, riichi: true }); return rec; };
  // 相手の捨てにロン → 一発
  let rec = base(); let st = R(meta, rec, T0 + 4000);
  rec.add(0, { p: 'p1', k: 'disc', f: st.mark, t: T0 + 5000, tile: st.drawn });
  st = R(meta, rec);
  rec.add(0, { p: 'p0', k: 'ron', f: st.mark, t: T0 + 5100 });
  st = R(meta, rec, T0 + 8000);
  assert.equal(st.phase, 'declare'); assert.equal(st.win.ctx.ippatsu, true, 'ロン（間のロン）');
  // 次のツモであがり → 一発
  rec = base(); st = R(meta, rec, T0 + 4000);
  rec.add(0, { p: 'p1', k: 'disc', f: st.mark, t: T0 + 5000, tile: st.drawn });
  st = R(meta, rec, T0 + 8000);
  assert.equal(st.turn, 0);
  rec.add(0, { p: 'p0', k: 'win', f: st.mark, t: T0 + 8500 });
  st = R(meta, rec);
  assert.equal(st.win.ctx.ippatsu, true, '次のツモ'); assert.equal(st.win.ctx.ikinari, false, '2回目の手番はいきなりでない');
  // 次のツモで捨てたら、その次の手番では付かない
  rec = base(); st = R(meta, rec, T0 + 4000);
  rec.add(0, { p: 'p1', k: 'disc', f: st.mark, t: T0 + 5000, tile: st.drawn });
  st = R(meta, rec, T0 + 8000);
  rec.add(0, { p: 'p0', k: 'disc', f: st.mark, t: T0 + 8500, tile: st.drawn });
  st = R(meta, rec, T0 + 12000);
  rec.add(0, { p: 'p1', k: 'disc', f: st.mark, t: T0 + 12500, tile: st.drawn });
  st = R(meta, rec, T0 + 16000);
  rec.add(0, { p: 'p0', k: 'win', f: st.mark, t: T0 + 16500 });
  st = R(meta, rec);
  assert.equal(st.win.ctx.ippatsu, false);
});

test('役満が重なっても30で1行・家族の名前はカタカナもひらがなに直して登録', () => {
  const sc = J.score(J.shapeOf([8]), ['kazokuAll', 'shimoAll'], true, 1, 0);
  assert.equal(sc.total, 31); assert.equal(sc.rows.filter((r) => r.pts === 30).length, 1);
  const G = require('../src/game.js');
  assert.equal(G.familyError('タロウ', []), null);
  assert.deepEqual(G.cleanFamily(['タロウ', 'たろう']), ['たろう']);
  assert.match(G.familyError('ヲサム', []), /牌に無い字/);
});

test('U4: ロンの取り消し・もどるは同時にロンした次の人に宣言を移す。もどるは1手番に1回', () => {
  const meta = metaOf(4, [21, 22, 23, 24]), rec = recOf();
  let st = R(meta, rec);
  rec.add(0, { p: 'p0', k: 'disc', f: st.mark, t: T0 + 1000, tile: st.drawn });
  st = R(meta, rec);
  rec.add(0, { p: 'p3', k: 'ron', f: st.mark, t: T0 + 1500 });
  rec.add(0, { p: 'p2', k: 'ron', f: st.mark, t: T0 + 1600 });
  st = R(meta, rec, T0 + 4000);
  assert.equal(st.win.p, 'p2');
  rec.add(0, { p: 'p2', k: 'back', f: st.mark, t: T0 + 5000 });
  st = R(meta, rec);
  assert.equal(st.phase, 'declare'); assert.equal(st.win.p, 'p3', '次に近い人へ'); assert.equal(st.start, T0 + 5000); assert.deepEqual(st.win.others, []);
  rec.add(0, { p: 'p3', k: 'to', f: st.mark, t: T0 + 35000 }); // 時間切れ（おまかせ無しなら取り消し → 次の人の手番）
  st = R(meta, rec);
  assert.ok(st.phase === 'turn' || st.phase === 'score' || st.phase === 'vote');
  if (st.phase === 'turn') assert.equal(st.turn, 1, '残りがいなければ捨てた人の次の人');
  // ツモ: あがり → もどる → あがり → もどる（2回目は無視）
  const rec2 = recOf();
  st = R(meta, rec2);
  rec2.add(0, { p: 'p0', k: 'win', f: st.mark, t: T0 + 1000 });
  st = R(meta, rec2);
  assert.equal(st.win.noBack, false);
  rec2.add(0, { p: 'p0', k: 'back', f: st.mark, t: T0 + 2000 });
  st = R(meta, rec2);
  rec2.add(0, { p: 'p0', k: 'win', f: st.mark, t: T0 + 3000 });
  st = R(meta, rec2);
  assert.equal(st.phase, 'declare'); assert.equal(st.win.noBack, true);
  rec2.add(0, { p: 'p0', k: 'back', f: st.mark, t: T0 + 4000 });
  assert.equal(R(meta, rec2).phase, 'declare', '2回目のもどるは無視');
});

test('時間制限なし（U6）: 手番・宣言・投票・点数発表に締め切りが無く to は無効、ロンの受付は10秒', () => {
  const meta = metaOf(3, [11, 12, 13], { untimed: true }), rec = recOf();
  let st = R(meta, rec);
  assert.equal(st.phase, 'turn'); assert.equal(st.deadline, null);
  rec.add(0, { p: 'p1', k: 'to', f: st.mark, t: T0 + 999999 });
  assert.equal(R(meta, rec).phase, 'turn', '時間切れは無い');
  rec.add(0, { p: 'p0', k: 'disc', f: st.mark, t: T0 + 600000, tile: st.drawn });
  st = R(meta, rec);
  assert.equal(st.phase, 'ron'); assert.equal(st.deadline, T0 + 600000 + 10000, 'ロンの受付は10秒');
  assert.equal(R(meta, rec, T0 + 600000 + 9999).phase, 'ron');
  st = R(meta, rec, T0 + 610000);
  assert.equal(st.phase, 'turn'); assert.equal(st.deadline, null);
  assert.ok(E.badMeta(metaOf(3, [1, 2, 3], { untimed: 'yes' })), 'untimed は真偽値');
});

test('時間切れの自動の捨てには印が付く（画面で知らせる）', () => {
  const meta = metaOf(2, [11, 12]), rec = recOf();
  let st = R(meta, rec);
  rec.add(0, { p: 'p1', k: 'to', f: st.mark, t: T0 + 46500 });
  st = R(meta, rec);
  assert.equal(st.river[0].auto, true);
  st = R(meta, rec, T0 + 50000);
  rec.add(0, { p: 'p1', k: 'disc', f: st.mark, t: T0 + 51000, tile: st.drawn });
  st = R(meta, rec);
  assert.equal(st.river[1].auto, undefined, '自分で捨てた牌には付かない');
});
