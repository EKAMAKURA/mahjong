// 牌・辞書・言葉の成立・形・役・点（仕様 §1・§3、原本 §2・§5〜§8）
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const J = require('../src/judge.js');
const D = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'words.json'), 'utf8'));
const dict = J.buildDict(D);
const A = (s) => Array.from(s);

test('牌: 234枚・内訳・オールマイティ4枚・「を」は無く「ー」はある', () => {
  assert.equal(J.TILES.length, 234);
  const cnt = J.countOf(J.TILES);
  for (const c of A('んきたこち')) assert.equal(cnt.get(c), 7, c);
  for (const c of A('いうしくつかよーとりふゆすはて')) assert.equal(cnt.get(c), 6, c);
  assert.equal(cnt.get('ま'), 5);
  for (const c of A('させけやあひらほおるえみなそろれにめもへむわのねぬ')) assert.equal(cnt.get(c), 4, c);
  assert.equal(cnt.get('*'), 4); assert.equal(cnt.get('を'), undefined); assert.equal(cnt.get('ー'), 6);
  assert.equal(J.LETTERS.length, 46);
});

test('辞書: 15,742語・牌の字だけ・原本と同じ', () => {
  assert.equal(D.words.length, 15742); assert.equal(D.count, 15742);
  const ok = new Set(J.LETTERS);
  for (const w of D.words) assert.ok(A(w.tiles).every((c) => ok.has(c)), w.tiles);
  const orig = ['02_実装中', '03_公開済み'].map((d) => path.join(__dirname, '..', '..', 'ゲーム仕様書', d, 'ひらがな麻雀_20261130', 'data', 'words.json')).find((p) => fs.existsSync(p));
  assert.ok(orig, '原本の words.json が見つかりません');
  assert.deepEqual(JSON.parse(fs.readFileSync(orig, 'utf8')), D);
  assert.match(D.source, /JMdict/); assert.match(D.source, /CC BY-SA/);
});

test('牌の字への置き換え・言葉の成立（辞書・「お」・家族・投票）', () => {
  assert.equal(J.toTiles('ガッコウ'), 'かつこう');
  assert.equal(J.toTiles('ぱんだ'), 'はんた');
  assert.equal(J.toTiles('ゔぁ'), 'うあ');
  assert.equal(J.wordStatus(dict, [], 'しり'), 'dict');
  assert.equal(J.wordStatus(dict, [], 'おしり'), dict.words.has('おしり') ? 'dict' : 'o');
  assert.equal(J.wordStatus(dict, [], 'おみす'), dict.words.has('おみす') ? 'dict' : 'o', 'おみず（牌の字）');
  assert.equal(J.wordStatus(dict, ['たろう'], 'たろう'), dict.words.has('たろう') ? 'dict' : 'family');
  assert.equal(J.wordStatus(dict, [], 'ほけほけほ'), 'vote');
  assert.equal(J.wordStatus(dict, [], 'お' + 'あ'), 'vote', '「お」＋1文字は成立しない（2文字以上の名詞だけ）');
});

test('形: 区切りの並びによらず決まる・7種', () => {
  assert.equal(J.shapeOf([3, 2, 3]).key, '332');
  assert.equal(J.shapeOf([1, 7]).key, '71');
  assert.equal(J.shapeOf([8]).pts, 30);
  assert.equal(J.shapeOf([4, 2, 2]), null);
  assert.deepEqual(J.SHAPES.map((s) => [s.key, s.pts, s.bind]), [['332', 1, true], ['44', 2, false], ['53', 3, false], ['2222', 4, true], ['62', 6, false], ['71', 15, false], ['8', 30, false]]);
});

test('役（自動）: しりとり・わっか（しりとりも）・頭そろえ・ふたご・さかさま・韻踏み・家族・家族一色', () => {
  const y = (ws, ctx) => J.autoYaku(ws, ctx).sort();
  assert.deepEqual(y(['りんこ', 'こあら', 'らつ']), ['shiritori'].sort(), 'しりとり（並べ替えて）');
  assert.deepEqual(y(['こあら', 'らつこ']), ['atama', 'shiritori', 'wakka'].sort().filter((k) => k !== 'atama'), 'わっか');
  assert.ok(y(['あいす', 'あめ', 'あき']).includes('atama'));
  assert.ok(y(['さくら', 'さくら', 'いし']).includes('futago'));
  assert.ok(!y(['さく', 'さく', 'いしや']).includes('futago'), 'ふたごは3文字以上');
  assert.ok(y(['しんふんし', 'かい']).includes('sakasama'));
  assert.ok(!y(['とまと', 'かいか']).includes('sakasama'), 'さかさまは4文字以上');
  assert.ok(y(['あんこ', 'いんこ']).includes('inbumi'));
  assert.ok(y(['あんこ', 'いんこ', 'こ']).includes('inbumi'), '短いほうの文字数で比べる');
  assert.ok(!y(['あんこ', 'いんか']).includes('inbumi'));
  assert.ok(!y(['しりとりあそひ']).includes('shiritori'), '言葉が1つの形は対象外');
  assert.deepEqual(y(['たろう', 'みか'], { family: ['たろう'] }), ['kazoku']);
  assert.deepEqual(y(['たろう', 'みか'], { family: ['たろう', 'みか'] }).includes('kazokuAll'), true);
  assert.ok(y(['あい'], { ikinari: true, ippatsu: true }).includes('ikinari'));
});

test('点の計算例（原本 §8）', () => {
  const S = (k) => J.SHAPES.find((s) => s.key === k);
  assert.equal(J.score(S('332'), ['shimo'], false, 0, 0).total, 2, '3・3・2＋下ネタ＝2');
  assert.equal(J.score(S('332'), ['shiritori'], false, 0, 0).total, 4, '3・3・2＋しりとり＝4');
  assert.equal(J.score(S('44'), ['shiritori'], false, 0, 0).total, 5, '4・4＋しりとり＝5');
  assert.equal(J.score(S('53'), ['hitokoto'], true, 0, 2).total, 7, '5・3＋ひとこと＋リーチ＋裏ドラ2＝7');
  assert.equal(J.score(S('2222'), ['shiritori'], false, 0, 0).total, 7, '2・2・2・2＋しりとり＝7');
});

test('点: 役縛り・数え役満の頭打ち・役満は30固定＋ドラ・下ネタ一色なら下ネタ+1は重ねない・リーチとドラは役縛りを満たさない', () => {
  const S = (k) => J.SHAPES.find((s) => s.key === k);
  assert.equal(J.score(S('332'), [], true, 2, 1).ok, false, 'リーチ・ドラだけでは役縛りを満たさない');
  assert.equal(J.score(S('332'), ['kazoku'], false, 0, 0).ok, false, '家族役は役縛りを満たさない');
  assert.equal(J.score(S('44'), [], false, 0, 0).ok, true);
  const cap = J.score(S('8'), ['shiritori', 'sakasama'], true, 2, 1);
  assert.equal(cap.base, 30); assert.equal(cap.total, 33, '数え役満は30で頭打ち、ドラ・裏ドラは足す');
  const ym = J.score(S('332'), ['shimoAll', 'shimo', 'shiritori'], true, 1, 1);
  assert.equal(ym.yakuman, true); assert.equal(ym.total, 32);
  assert.ok(!ym.rows.some((r) => r.key === 'shimo'));
});

test('おまかせ（一番高い分け方）・あがれる判定・オールマイティ・テンパイ', () => {
  const b = J.best(dict, [], A('くさいおとうさん'), {});
  assert.ok(b && b.total >= 3, 'あがれる');
  for (const w of b.words) assert.notEqual(J.wordStatus(dict, [], w), 'vote', 'おまかせは成立する言葉だけ');
  assert.equal(b.words.join('').length, 8);
  assert.ok(J.canWin(dict, [], A('くさいおとう*ん'), {}), 'オールマイティで埋まる');
  const w = J.waits(dict, [], A('くさいおとうさ'), {});
  assert.ok(w.includes('ん'), 'くさい＋おとうさ？ → ん');
  for (const c of w.slice(0, 5)) assert.ok(J.canWin(dict, [], A('くさいおとうさ').concat([c]), {}), c + ' で本当にあがれる');
  assert.ok(J.hints(dict, A('くさいおとうさん'), 5).length > 0);
});

test('探索の速さと決定性: オールマイティ4枚・あがれない手でも速い・並び順によらない', () => {
  for (const s of ['****きたこち', '****しりとり', '***ぬぬぬねね', '**いうしくつか']) {
    const t0 = Date.now();
    const b1 = J.best(dict, [], A(s), {});
    const b2 = J.best(dict, [], A(s).reverse(), {});
    J.waits(dict, [], A(s).slice(0, 7), {}, 1); // オールマイティのある手は、テンパイかどうかだけを調べる（画面・リーチの検査と同じ）
    assert.ok(Date.now() - t0 < 3000, s + ' が3秒以内');
    assert.deepEqual(b1, b2, s + ' 並び順で結果が変わらない');
  }
  assert.equal(J.best(dict, [], A('***ぬぬぬねね'), {}), null, 'あがれない手は null');
  // 総当たり（46字を1つずつ足す）と waits が一致
  for (const s of ['くさいおとうさ', 'りんこあらつこ', 'しんふんしかい']) {
    const bw = J.LETTERS.filter((c) => J.canWin(dict, [], A(s).concat([c]), {}));
    assert.deepEqual(J.waits(dict, [], A(s), {}), bw, s);
  }
});

test('あがれるとテンパイが一致する: 待ちの字を引けば必ずおまかせがある（実装レビュー 中1）', () => {
  // 3・3・2 の分け方が多く、役のつく分け方（はんと／あゆみ／とあ のしりとり）が後ろにある手
  assert.ok(J.best(dict, [], A('みああんはゆ*と'), {}), '役のつく分け方を打ち切りで取りこぼさない');
  for (const s of ['みああんはゆ*', 'くさいおとうさ', 'しんふんしかい']) {
    const w = J.waits(dict, [], A(s), {});
    for (const c of w) assert.ok(J.best(dict, [], A(s).concat([c]), {}), s + '+' + c);
  }
  // オールマイティ1枚の7枚でテンパイかどうか（max 1）は速い
  for (const s of ['くさいおと*さ', '*しりとりあそ', '**いうしくつ']) {
    const t0 = Date.now();
    assert.equal(J.waits(dict, [], A(s), {}, 1).length, 1, s);
    assert.ok(Date.now() - t0 < 1500, s + ' が1.5秒以内');
  }
});
