/* ひらがな麻雀: 牌・言葉の成立・あがりの形・役・点（純粋な計算。仕様 docs/01_spec.md §1・§3、原本 README §2・§5〜§8）
 * 分け方の探索は原本 sim/core.py（形ごとの分け方探索・オールマイティ対応）の考え方を JavaScript で書き直したもの。
 * ブラウザでは window.MJJ、Node では module.exports。 */
(function (root) {
  'use strict';
  const isNode = typeof module !== 'undefined' && module.exports;

  // ---- 牌（原本 §2。234枚。'*' はオールマイティ） ----
  const COUNTS = [
    [7, 'んきたこち'], [6, 'いうしくつかよーとりふゆすはて'], [5, 'ま'],
    [4, 'させけやあひらほおるえみなそろれにめもへむわのねぬ'], [4, '*'],
  ];
  const TILES = []; // 番号 → 字
  for (const [n, chars] of COUNTS) for (const c of Array.from(chars)) for (let i = 0; i < n; i++) TILES.push(c);
  const WILD = '*';
  const LETTERS = Array.from(new Set(TILES.filter((c) => c !== WILD)));

  /** 読み（ひらがな・カタカナ・濁音・小文字）を牌の字に（を は牌が無いので そのまま → 成立しない） */
  const FOLD = { が: 'か', ぎ: 'き', ぐ: 'く', げ: 'け', ご: 'こ', ざ: 'さ', じ: 'し', ず: 'す', ぜ: 'せ', ぞ: 'そ', だ: 'た', ぢ: 'ち', づ: 'つ', で: 'て', ど: 'と', ば: 'は', び: 'ひ', ぶ: 'ふ', べ: 'へ', ぼ: 'ほ', ぱ: 'は', ぴ: 'ひ', ぷ: 'ふ', ぺ: 'へ', ぽ: 'ほ', ぁ: 'あ', ぃ: 'い', ぅ: 'う', ぇ: 'え', ぉ: 'お', っ: 'つ', ゃ: 'や', ゅ: 'ゆ', ょ: 'よ', ゎ: 'わ', ゔ: 'う' };
  function toTiles(s) {
    let out = '';
    for (const ch of String(s)) {
      let c = ch.codePointAt(0);
      if (c >= 0x30a1 && c <= 0x30f6) c -= 0x60; // カタカナ→ひらがな
      const h = String.fromCodePoint(c);
      out += FOLD[h] || (h === 'ｰ' || h === '－' || h === '〜' ? 'ー' : h);
    }
    return out;
  }

  // ---- 辞書 ----
  /** D = data/words.json。{ words: Set(tiles), nouns: Set(2文字以上の名詞), byKey: Map(並べた字→[言葉]), byLen: [[言葉]] } */
  function buildDict(D) {
    const words = new Set(), nouns = new Set(), byKey = new Map(), byLen = Array.from({ length: 9 }, () => []);
    for (const w of D.words) {
      const t = w.tiles;
      if (!t || words.has(t)) continue;
      words.add(t);
      if (/noun/.test(w.pos) && Array.from(t).length >= 2) nouns.add(t);
    }
    // 「お」のルールの言葉も探索に入れる（辞書になくても成立）
    const all = new Set(words);
    for (const n of nouns) if (Array.from(n).length <= 7) all.add('お' + n);
    for (const t of all) {
      const L = Array.from(t).length; if (L > 8) continue;
      const k = Array.from(t).sort().join('');
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k).push(t);
      byLen[L].push(t);
    }
    return { words, nouns, byKey, byLen };
  }
  /** 言葉の成立: 'dict'（辞書）・'o'（「お」＋名詞）・'family'（家族の名前）・'vote'（投票） */
  function wordStatus(dict, family, w) {
    if (dict.words.has(w)) return 'dict';
    if ((family || []).includes(w)) return 'family';
    if (w.startsWith('お') && dict.nouns.has(w.slice(1))) return 'o';
    return 'vote';
  }

  // ---- 形（原本 §6） ----
  const SHAPES = [
    { key: '332', lens: [3, 3, 2], pts: 1, bind: true }, { key: '44', lens: [4, 4], pts: 2, bind: false }, { key: '53', lens: [5, 3], pts: 3, bind: false },
    { key: '2222', lens: [2, 2, 2, 2], pts: 4, bind: true }, { key: '62', lens: [6, 2], pts: 6, bind: false }, { key: '71', lens: [7, 1], pts: 15, bind: false }, { key: '8', lens: [8], pts: 30, bind: false },
  ];
  /** 区切り（言葉の文字数の並び）から形。順番は問わない（3・2・3 も 3・3・2） */
  function shapeOf(lens) {
    const k = lens.slice().sort((a, b) => b - a).join('');
    return SHAPES.find((s) => s.lens.slice().sort((a, b) => b - a).join('') === k) || null;
  }

  // ---- 役（原本 §7） ----
  const YAKU = {
    shimo: { name: '下ネタ', pts: 1, vote: true, bind: true }, hitokoto: { name: 'ひとこと', pts: 1, vote: true, bind: true },
    kazoku: { name: '家族役', pts: 1, vote: false, bind: false }, ikinari: { name: 'いきなり', pts: 1, vote: false, bind: false },
    ippatsu: { name: '一発', pts: 1, vote: false, bind: false }, shiritori: { name: 'しりとり', pts: 3, vote: false, bind: true },
    isshoku: { name: '一色', pts: 3, vote: true, bind: true }, atama: { name: '頭そろえ', pts: 5, vote: false, bind: true },
    futago: { name: 'ふたご', pts: 6, vote: false, bind: true }, sakasama: { name: 'さかさま', pts: 10, vote: false, bind: true },
    inbumi: { name: '韻踏み', pts: 10, vote: false, bind: true }, wakka: { name: 'わっか', pts: 10, vote: false, bind: true },
    shimoAll: { name: '下ネタ一色', pts: 30, vote: true, bind: true, yakuman: true }, kazokuAll: { name: '家族一色', pts: 30, vote: false, bind: true, yakuman: true },
  };
  const YAKUMAN = 30, CAP = 30;
  function perms(a) { if (a.length <= 1) return [a.slice()]; const out = []; a.forEach((x, i) => { for (const p of perms(a.slice(0, i).concat(a.slice(i + 1)))) out.push([x].concat(p)); }); return out; }
  const last = (w) => Array.from(w).slice(-1)[0], first = (w) => Array.from(w)[0];
  function chain(ws, ring) { for (const p of perms(ws)) { let ok = true; for (let i = 0; i < p.length - (ring ? 0 : 1); i++) if (last(p[i]) !== first(p[(i + 1) % p.length])) { ok = false; break; } if (ok) return true; } return false; }
  /** 自動判定の役（牌の字で）。ws: 言葉（牌の字）、ctx: {family, ikinari, ippatsu} */
  function autoYaku(ws, ctx) {
    ctx = ctx || {};
    const out = [];
    const fam = ctx.family || [];
    const multi = ws.length >= 2;
    if (ws.length && ws.every((w) => fam.includes(w))) out.push('kazokuAll');
    else if (ws.some((w) => fam.includes(w))) out.push('kazoku');
    if (ctx.ikinari) out.push('ikinari');
    if (ctx.ippatsu) out.push('ippatsu');
    if (multi && chain(ws, true)) out.push('wakka', 'shiritori'); // わっかが成立したら しりとりも
    else if (multi && chain(ws, false)) out.push('shiritori');
    if (multi && new Set(ws.map(first)).size === 1) out.push('atama');
    for (let i = 0; i < ws.length; i++) for (let j = i + 1; j < ws.length; j++) if (ws[i] === ws[j] && Array.from(ws[i]).length >= 3 && !out.includes('futago')) out.push('futago');
    if (ws.some((w) => Array.from(w).length >= 4 && Array.from(w).reverse().join('') === w)) out.push('sakasama');
    if (multi) {
      let ok = true;
      for (let i = 0; i < ws.length && ok; i++) for (let j = i + 1; j < ws.length; j++) {
        const a = Array.from(ws[i]), b = Array.from(ws[j]), k = Math.min(2, a.length, b.length);
        if (a.slice(-k).join('') !== b.slice(-k).join('')) { ok = false; break; }
      }
      if (ok) out.push('inbumi');
    }
    return out;
  }

  /**
   * 点（原本 §8）。shape: SHAPES の1つ、yaku: 成立した役のキー、riichi: bool、dora・ura: 枚数
   * 戻り値 { total, base, rows:[{key,name,pts}], yakuman, ok（役縛り）}
   */
  function score(shape, yaku, riichi, dora, ura) {
    const ys = yaku.slice();
    if (ys.includes('shimoAll')) { const i = ys.indexOf('shimo'); if (i >= 0) ys.splice(i, 1); } // 下ネタ一色なら下ネタ+1は重ねない
    const ok = !shape.bind || ys.some((k) => YAKU[k] && YAKU[k].bind);
    const rows = [];
    const ym = ys.filter((k) => YAKU[k] && YAKU[k].yakuman);
    let base;
    if (ym.length) { base = YAKUMAN; rows.push({ key: ym[0], name: ym.map((k) => YAKU[k].name).join('・'), pts: YAKUMAN }); } // 役満が重なっても30（1行にまとめる）
    else {
      rows.push({ key: 'shape', name: shape.lens.join('・'), pts: shape.pts });
      for (const k of ys) rows.push({ key: k, name: YAKU[k].name, pts: YAKU[k].pts });
      if (riichi) rows.push({ key: 'riichi', name: 'リーチ', pts: 1 });
      base = Math.min(CAP, rows.reduce((a, r) => a + r.pts, 0));
    }
    if (dora) rows.push({ key: 'dora', name: 'ドラ', pts: dora });
    if (ura) rows.push({ key: 'ura', name: '裏ドラ', pts: ura });
    return { total: base + (dora || 0) + (ura || 0), base, rows, yakuman: ym.length > 0, ok };
  }

  // ---- 探索（おまかせ・ヒント・テンパイ） ----
  /** 字の数を数える */
  const countOf = (arr) => { const m = new Map(); for (const c of arr) m.set(c, (m.get(c) || 0) + 1); return m; };
  /** 言葉 w を、手の字の数 cnt と オールマイティ wild 枚で作れるか。作れるなら使うオールマイティの数 */
  function needWild(w, cnt) { const need = countOf(Array.from(w)); let wild = 0; for (const [c, n] of need) { const have = cnt.get(c) || 0; if (have < n) wild += n - have; } return wild; }
  /**
   * 辞書から「長さ L、字 real（並べ替え済み）を全部含み、ほかに w 字ある言葉」を辞書の順で引く。
   * w=0 は字の並びの索引、w=1・2 は「字を w 個抜いた並び」の索引（初めて使うときに作る）、w≥3 は一番少ない字の索引で絞る
   */
  function candDict(dict, L, real, w) {
    if (w === 0) return dict.byKey.get(real) || [];
    if (w <= 2) {
      if (!dict._sub) dict._sub = [];
      if (!dict._sub[w]) {
        const m = new Map();
        dict.byLen.forEach((ws, len) => {
          if (len < w) return;
          for (const x of ws) {
            const a = Array.from(x).sort();
            const keys = new Set();
            for (let i = 0; i < a.length; i++) {
              if (w === 1) keys.add(len + '|' + a.slice(0, i).concat(a.slice(i + 1)).join(''));
              else for (let j = i + 1; j < a.length; j++) keys.add(len + '|' + a.filter((_, q) => q !== i && q !== j).join(''));
            }
            for (const k of keys) { if (!m.has(k)) m.set(k, []); m.get(k).push(x); }
          }
        });
        dict._sub[w] = m;
      }
      return dict._sub[w].get(L + '|' + real) || [];
    }
    if (!dict._byLetter) {
      dict._byLetter = dict.byLen.map((ws) => { const m = new Map(); for (const x of ws) for (const ch of new Set(Array.from(x))) { if (!m.has(ch)) m.set(ch, []); m.get(ch).push(x); } return m; });
    }
    let base = dict.byLen[L];
    for (const ch of new Set(Array.from(real))) { const l = dict._byLetter[L].get(ch) || []; if (l.length < base.length) base = l; }
    const cnt = countOf(Array.from(real));
    return base.filter((x) => needWild(x, cnt) === w);
  }
  /**
   * 手の字（8枚、'*' あり）を形の言葉に分ける方法を列挙する（成立する言葉だけ: 辞書・「お」・家族）
   * 戻り値 [[言葉…]]（多すぎるときは limit で打ち切り。1つの牌の分け方あたり perPart まで）
   * 探し方: 8枚を形の大きさの組に分け（同じ字の並びになる分け方は1回だけ）、組ごとに
   * 「組の字を全部含み、残りをオールマイティで埋められる言葉」を引く。候補が空の組があれば即打ち切るので、
   * あがれない手でも時間が爆発しない。手の並び順によらず結果は同じ（先に字を並べ替える）。
   */
  function splits(dict, family, hand, lens, limit, perPart, accept, rawCap, rawTotal) {
    limit = limit || 400; perPart = perPart || 60; rawCap = rawCap || 4000; rawTotal = rawTotal || Infinity;
    let rawAll = 0; // 全部の組分けで調べた数（rawTotal まで）
    const out = [];
    const tiles = hand.slice().sort();
    if (lens.reduce((a, b) => a + b, 0) !== tiles.length) return out;
    const famKey = (family || []).join(',');
    if (!dict._cand || dict._cand.size > 50000) dict._cand = new Map();
    const memo = dict._cand;
    const cand = (L, real, w) => {
      const key = famKey + '|' + L + '|' + real + '|' + w;
      let c = memo.get(key);
      if (!c) {
        const cnt = countOf(Array.from(real));
        const fam = (family || []).filter((f) => Array.from(f).length === L && Array.from(f).every((ch) => LETTERS.includes(ch)) && !dict.words.has(f));
        c = candDict(dict, L, real, w).concat(fam.filter((x) => needWild(x, cnt) === w));
        memo.set(key, c);
      }
      return c;
    };
    const order = lens.map((L, i) => [L, i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
    const seen = new Set();
    const groups = new Array(order.length);
    const emit = () => {
      // 組ごとの字（並べ替え済み）。同じ大きさの組は順不同なので、鍵では並べ替える
      const gs = groups.map((g) => g.map((i) => tiles[i]).join(''));
      const key = order.map((o, i) => o[0] + ':' + gs[i]).sort().join('/');
      if (seen.has(key)) return;
      seen.add(key);
      const lists = gs.map((g, i) => { const real = g.replace(/\*/g, ''); return cand(order[i][0], real, g.length - real.length); });
      if (lists.some((l) => l.length === 0)) return;
      const pick = new Array(lens.length);
      let n = 0, raw = 0;
      // accept があれば、条件に合う分け方だけを数える（回数の上限は合うものの数。調べる数は rawCap まで）
      const rec = (i, minJ) => {
        if (n >= perPart || out.length >= limit || raw >= rawCap || rawAll >= rawTotal) return;
        if (i === order.length) { raw++; rawAll++; const ws = pick.slice(); if (accept && !accept(ws)) return; out.push(ws); n++; return; }
        const sameAsPrev = i > 0 && order[i - 1][0] === order[i][0] && gs[i - 1] === gs[i];
        for (let j = sameAsPrev ? minJ : 0; j < lists[i].length; j++) {
          pick[order[i][1]] = lists[i][j];
          rec(i + 1, j);
          if (n >= perPart || out.length >= limit || raw >= rawCap || rawAll >= rawTotal) return;
        }
      };
      rec(0, 0);
    };
    const used = new Array(tiles.length).fill(false);
    const part = (gi) => {
      if (out.length >= limit || rawAll >= rawTotal) return;
      if (gi === order.length) { emit(); return; }
      const L = order[gi][0];
      const rest = []; for (let i = 0; i < tiles.length; i++) if (!used[i]) rest.push(i);
      // 同じ大きさの組が続くときは、組の最初の牌の番号を増える順にして重複を避ける
      const minFirst = gi > 0 && order[gi - 1][0] === L ? groups[gi - 1][0] : -1;
      const pickG = [];
      const choose = (start) => {
        if (pickG.length === L) {
          groups[gi] = pickG.slice();
          for (const i of pickG) used[i] = true;
          part(gi + 1);
          for (const i of pickG) used[i] = false;
          return;
        }
        for (let s = start; s < rest.length; s++) {
          if (pickG.length === 0 && rest[s] <= minFirst) continue;
          pickG.push(rest[s]); choose(s + 1); pickG.pop();
          if (out.length >= limit) return;
        }
      };
      choose(0);
    };
    part(0);
    return out;
  }
  /** おまかせ: 自動判定の役だけで一番点の高い分け方。{shape, words, auto, total} か null */
  function best(dict, family, hand, ctx) {
    let top = null;
    for (const sh of SHAPES.slice().sort((a, b) => b.pts - a.pts)) {
      if (top && sh.pts + 40 < top.total) continue;
      // 役縛りの形は、役のつく分け方だけを数える（300通りの打ち切りで役のつく分け方を取りこぼさない）
      const accept = sh.bind ? (ws) => score(sh, autoYaku(ws, Object.assign({ family }, ctx)), false, 0, 0).ok : null;
      for (const ws of splits(dict, family, hand, sh.lens, 300, 60, accept, 200, 3000)) {
        const auto = autoYaku(ws, Object.assign({ family }, ctx));
        const sc = score(sh, auto, ctx && ctx.riichi, 0, 0);
        if (!sc.ok) continue;
        if (!top || sc.total > top.total) top = { shape: sh, words: ws, auto, total: sc.total };
      }
    }
    return top;
  }
  /** あがれるか（自動判定の言葉だけで） */
  const canWin = (dict, family, hand, ctx) => !!best(dict, family, hand, ctx);
  /**
   * テンパイ: 7枚に何か1枚足せばあがれる字の一覧（オールマイティは数えない。LETTERS の順）。
   * 7枚＋仮のオールマイティ1枚の探索で候補の字を集め、候補を1つずつ best（あがれる＝おまかせがある）で確かめる。
   * そのため「待ちの字を引けば必ず best であがれる」（仕様 §9.1 と §9.3 が一致）。max 個確かめたら打ち切る（リーチの検査は 1）
   */
  const waitCache = new Map();
  function waits(dict, family, hand7, ctx, max) {
    max = max || LETTERS.length;
    const key = hand7.slice().sort().join('') + '|' + (family || []).join(',') + '|' + JSON.stringify(ctx || {}) + '|' + max;
    if (waitCache.has(key)) return waitCache.get(key);
    const base = countOf(hand7);
    const realWild = base.get(WILD) || 0;
    const found = new Set();
    for (const sh of SHAPES) {
      for (const ws of splits(dict, family, hand7.concat([WILD]), sh.lens, 3000, 200)) {
        const need = countOf(ws.join(''));
        const fill = [];
        for (const [c, n] of need) { const have = base.get(c) || 0; for (let i = have; i < n; i++) fill.push(c); }
        if (fill.length !== realWild + 1) continue;
        for (const c of fill) found.add(c);
      }
      if (found.size === LETTERS.length) break;
    }
    const out = [];
    for (const c of LETTERS) {
      if (out.length >= max) break;
      if (found.has(c) && best(dict, family, hand7.concat([c]), ctx)) out.push(c);
    }
    if (waitCache.size > 2000) waitCache.clear();
    waitCache.set(key, out);
    return out;
  }
  /** 手で作れる言葉の候補（ヒント用。長い順に最大 n 個） */
  function hints(dict, hand, n) {
    const wildN = hand.filter((c) => c === WILD).length, cnt = countOf(hand.filter((c) => c !== WILD));
    const out = [];
    for (let L = Math.min(8, hand.length); L >= 2 && out.length < (n || 8); L--) for (const w of dict.byLen[L]) { if (needWild(w, cnt) <= wildN) { out.push(w); if (out.length >= (n || 8)) break; } }
    return out;
  }

  const api = { TILES, WILD, LETTERS, COUNTS, toTiles, buildDict, wordStatus, SHAPES, shapeOf, YAKU, YAKUMAN, CAP, autoYaku, score, splits, best, canWin, waits, hints, needWild, countOf };
  if (isNode) module.exports = api;
  else root.MJJ = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
