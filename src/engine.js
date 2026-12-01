/* ひらがな麻雀: 進行の再生（純粋な計算。仕様 docs/01_spec.md §2〜§4・§9）
 * 全端末が同じ meta と記録から同じ状態を出す。端末の時刻・presence は見ない。
 * 例外は now（任意）: ロンの受付（記録なしで締める §9.3）を締めてよい時刻かどうかにだけ使う。
 * ブラウザでは window.MJE、Node では module.exports。 */
(function (root) {
  'use strict';
  const isNode = typeof module !== 'undefined' && module.exports;
  const J = isNode ? require('./judge.js') : root.MJJ;

  const ENGINE_VER = 1;
  const MIN_PLAYERS = 2, MAX_PLAYERS = 5, START_POINTS = 100, HAND = 7, FAMILY_MAX = 20;
  const LIMIT = { turn: 20000, first: 45000, ron: 3000, declare: 30000, vote: 10000, score: 20000, ronUntimed: 10000 };
  const KINDS = ['disc', 'win', 'ron', 'decl', 'back', 'next', 'to'];
  const PEN = { word: 2, bind: 1 };

  /** 乱数（x = x*1664525+1013904223 mod 2^32） */
  function lcg(seed) { let x = seed >>> 0; return () => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return x / 4294967296; }; }
  /** 山: 牌の番号 0〜233 を種で Fisher–Yates（末尾から） */
  function wallOf(seed) {
    const a = J.TILES.map((_, i) => i), rnd = lcg(seed);
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  }
  const letter = (id) => J.TILES[id];
  /** 局の配り（§9.2）。dealer 席から順に7枚ずつ先頭から。ドラ・裏ドラは末尾から（オールマイティは飛ばす） */
  function dealRound(seed, nPlayers, dealer) {
    const wall = wallOf(seed);
    const hands = Array.from({ length: nPlayers }, () => []);
    let pos = 0;
    for (let i = 0; i < nPlayers; i++) { const s = (dealer + i) % nPlayers; hands[s] = wall.slice(pos, pos + HAND); pos += HAND; }
    let end = wall.length;
    const flip = () => { while (end > pos) { end -= 1; if (letter(wall[end]) !== J.WILD) return wall[end]; } return null; };
    const dora = flip(), ura = flip();
    return { wall, hands, drawPos: pos, drawEnd: end, dora, ura };
  }

  /** 家族の名前（meta.family のひらがな）→ 牌の字。1〜8字・牌の字だけのもの（§9.7） */
  function familyTiles(list) {
    const out = [];
    for (const s of list || []) {
      if (typeof s !== 'string') continue;
      const t = J.toTiles(s.trim());
      const a = Array.from(t);
      if (a.length >= 1 && a.length <= 8 && a.every((c) => J.LETTERS.includes(c)) && !out.includes(t)) out.push(t);
    }
    return out;
  }

  /** meta が正しくなければ理由の文字列 */
  function badMeta(meta) {
    if (!meta || typeof meta !== 'object') return 'meta';
    const ps = Array.from(meta.players || []), n = ps.length;
    if (n < MIN_PLAYERS || n > MAX_PLAYERS || new Set(ps).size !== n || !ps.every((p) => typeof p === 'string' && p)) return '参加者';
    const sd = Array.from(meta.seeds || []);
    if (sd.length !== n || !sd.every((s) => Number.isInteger(s) && s >= 0)) return '種';
    if (meta.family != null && (!Array.isArray(meta.family) || meta.family.length > FAMILY_MAX || !meta.family.every((s) => typeof s === 'string' && s.length <= 16))) return '家族の名前';
    if (typeof meta.createdAt !== 'number') return '時刻';
    if (meta.untimed != null && typeof meta.untimed !== 'boolean') return '時間制限';
    return null;
  }

  /** log/{k} の {a0:…, a1:…} または配列 → 番号順の配列 */
  function logArr(o) {
    if (Array.isArray(o)) return o;
    if (!o || typeof o !== 'object') return [];
    return Object.keys(o).filter((k) => /^a\d+$/.test(k)).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1))).map((k) => o[k]);
  }
  const intArr = (o) => (Array.isArray(o) ? o : o && typeof o === 'object' ? Object.keys(o).filter((k) => /^\d+$/.test(k)).sort((a, b) => a - b).map((k) => o[k]) : null);

  /**
   * 宣言の中身を検査して言葉に直す（§9.6）。hand8: 8枚の番号。正しくなければ null
   * 戻り値 { order, shape, words[牌の字], show[表示の字], wildMap, claims }
   */
  function parseDecl(d, hand8) {
    if (!d || typeof d !== 'object') return null;
    const order = intArr(d.order), lens = intArr(d.shape);
    if (!order || order.length !== 8 || !order.every((x) => Number.isInteger(x))) return null;
    if (order.slice().sort((a, b) => a - b).join(',') !== hand8.slice().sort((a, b) => a - b).join(',')) return null;
    if (!lens || !lens.every((x) => Number.isInteger(x) && x >= 1 && x <= 8)) return null;
    const shape = J.shapeOf(lens);
    if (!shape || lens.reduce((a, b) => a + b, 0) !== 8) return null;
    const wilds = order.filter((id) => letter(id) === J.WILD);
    const w = d.wild && typeof d.wild === 'object' ? d.wild : {};
    const wk = Object.keys(w);
    if (wk.length !== wilds.length || !wilds.every((id) => typeof w[id] === 'string' && J.LETTERS.includes(w[id]))) return null;
    const lettersOf = order.map((id) => (letter(id) === J.WILD ? w[id] : letter(id)));
    const kana = d.kana && typeof d.kana === 'object' ? d.kana : {};
    const showOf = order.map((id, i) => { const s = kana[id]; return typeof s === 'string' && Array.from(s).length === 1 && J.toTiles(s) === lettersOf[i] ? s : lettersOf[i]; });
    const words = [], show = [];
    let p = 0;
    for (const L of lens) { words.push(lettersOf.slice(p, p + L).join('')); show.push(showOf.slice(p, p + L).join('')); p += L; }
    const c = d.claims && typeof d.claims === 'object' ? d.claims : {};
    const claims = {};
    if (c.hitokoto === true) claims.hitokoto = true;
    if (typeof c.isshoku === 'string' && c.isshoku.trim() && Array.from(c.isshoku.trim()).length <= 12 && words.length >= 2) claims.isshoku = c.isshoku.trim();
    if (c.shimo === true) claims.shimo = true;
    if (c.shimoAll === true) claims.shimoAll = true;
    return { order, shape, lens, words, show, claims };
  }

  /** 言葉（牌の字）の並びに合わせて牌を並べ、オールマイティの字を決めた宣言 {order, shape, wild}（おまかせ用） */
  function declOf(ids, words) {
    const pool = ids.slice().sort((a, b) => a - b), order = [], wild = {};
    for (const word of words) for (const ch of Array.from(word)) {
      let i = pool.findIndex((id) => letter(id) === ch);
      if (i < 0) { i = pool.findIndex((id) => letter(id) === J.WILD); if (i < 0) return null; wild[pool[i]] = ch; }
      order.push(pool[i]); pool.splice(i, 1);
    }
    return { order, shape: words.map((x) => Array.from(x).length), wild };
  }

  /**
   * 記録から状態を出す。
   * rec = { log: {k: {a0…}|[…]}, votes: {k: {n: {pid: {items, t}}}} }、dict = MJJ.buildDict(words.json)、now（任意）
   * 主な戻り値: phase 'turn'|'ron'|'declare'|'vote'|'score'|'final'、k、n、start、deadline、mark、stopped、
   *   players、names、points{pid}、seat{pid}、dealer、turn（席）、hands{pid:[番号]}、drawn、river[{p,tile,t,riichi}]、
   *   riichi{pid}、dora・ura（牌の番号）、wallLeft、rons[pid]（ron の場面）、win（宣言・投票の中身）、voted{pid}、
   *   result（score の場面の結果）、results[]、events[]、standings（final）
   */
  function replay(meta, rec, dict, now) {
    rec = rec || {};
    const logs = rec.log || {}, voteRec = rec.votes || {};
    const st = {
      phase: 'turn', k: 0, n: 0, start: meta && meta.createdAt, stopped: null, limit: null,
      players: [], names: Object.assign({}, (meta && meta.names) || {}), points: {}, seat: {},
      dealer: 0, turn: 0, hands: {}, drawn: null, river: [], riichi: {}, dora: null, ura: null, wallLeft: 0,
      rons: [], win: null, voted: {}, result: null, results: [], events: [], noWin: false,
    };
    const bad = badMeta(meta);
    if (bad) { st.stopped = bad; return finish(st); }
    const P = meta.players.slice(), NP = P.length;
    st.players = P;
    P.forEach((p, i) => { st.points[p] = START_POINTS; st.seat[p] = i; });
    const family = familyTiles(meta.family);
    st.family = family;
    let R = null; // 局の途中経過 { wall, drawPos, drawEnd, turnsTaken{pid}, ippatsu{pid}, lastDisc }

    const isP = (p) => P.includes(p);
    const pidAt = (s) => P[((s % NP) + NP) % NP];
    const untimed = meta.untimed === true;
    /** 場面の制限時間。時間制限なし（U6）なら null（ロンの受付だけは10秒。記録なしで締めるため） */
    const lim = (k) => (untimed ? (k === 'ron' ? LIMIT.ronUntimed : null) : LIMIT[k]);
    const begin = (phase, t, limit) => { st.phase = phase; st.start = t; st.limit = limit; st.n += 1; };

    const startRound = (k, t) => {
      st.k = k;
      if (k >= NP) { st.phase = 'final'; st.start = t; st.limit = null; st.standings = standings(st); return; }
      const dealer = k % NP;
      const d = dealRound(meta.seeds[k], NP, dealer);
      R = { wall: d.wall, drawPos: d.drawPos, drawEnd: d.drawEnd, turnsTaken: {}, ippatsu: {}, lastDisc: null };
      st.dealer = dealer; st.n = 0; st.hands = {}; P.forEach((p, i) => { st.hands[p] = d.hands[i]; });
      st.river = []; st.riichi = {}; st.dora = d.dora; st.ura = d.ura; st.rons = []; st.win = null; st.result = null; st.voted = {};
      beginTurn(dealer, t, true);
    };
    const wallLeft = () => R.drawEnd - R.drawPos;
    const beginTurn = (s, t, first) => {
      st.turn = ((s % NP) + NP) % NP; st.rons = []; st.win = null; st.noWin = false; st.backUsed = false;
      if (wallLeft() <= 0) { ryukyoku(t); return; }
      st.drawn = R.wall[R.drawPos]; R.drawPos += 1;
      const p = pidAt(st.turn);
      R.turnsTaken[p] = (R.turnsTaken[p] || 0) + 1;
      if (R.ippatsu[p] === 'wait') R.ippatsu[p] = 'turn';
      begin('turn', t, lim(first ? 'first' : 'turn'));
    };
    /** ツモあがりの取り消し・もどる: 同じ人がツモ牌を持ったまま（§9.3・§9.5） */
    const resumeTurn = (t, noWin) => { st.rons = []; st.win = null; st.noWin = !!noWin; begin('turn', t, lim('turn')); };
    const ryukyoku = (t) => {
      st.drawn = null;
      st.result = { k: st.k, draw: true };
      st.results.push(st.result);
      begin('score', t, lim('score'));
    };

    // ---- 手番 ----
    const discard = (p, tile, riichiFlag, t, auto) => {
      const h = st.hands[p].concat([st.drawn]);
      const rest = h.filter((x) => x !== tile);
      let riichi = false;
      if (riichiFlag && !st.riichi[p] && wallLeft() > 0) {
        riichi = J.waits(dict, family, rest.map(letter), {}, 1).length > 0; // 待ちの字を引けば必ずあがれる（best で確かめた字があるか）
      }
      st.hands[p] = rest; st.drawn = null;
      if (R.ippatsu[p] === 'turn') R.ippatsu[p] = false;
      if (riichi) { st.riichi[p] = { at: st.river.length, t }; R.ippatsu[p] = 'wait'; }
      st.river.push(auto ? { p, tile, t, riichi, auto: true } : { p, tile, t, riichi });
      R.lastDisc = { p, tile, t };
      begin('ron', t, lim('ron'));
    };
    const validDisc = (p, tile) => {
      if (!Number.isInteger(tile)) return false;
      if (st.riichi[p]) return tile === st.drawn; // リーチ後はツモ牌だけ
      return tile === st.drawn || st.hands[p].includes(tile);
    };

    // ---- ロン ----
    const closeRon = (t) => {
      const d = R.lastDisc;
      if (st.rons.length) {
        const ds = st.seat[d.p];
        const sorted = st.rons.slice().sort((a, b) => ((st.seat[a] - ds + NP) % NP) - ((st.seat[b] - ds + NP) % NP));
        openRon(sorted, t);
      } else beginTurn(st.seat[d.p] + 1, t, false);
    };
    /** ロンの宣言を優先の順の先頭の人に。残りは取り消しのときに順に移す（U4） */
    const openRon = (queue, t) => {
      const d = R.lastDisc, p = queue[0];
      openDeclare(p, 'ron', st.hands[p].concat([d.tile]), d.p, d.tile, t, { ippatsu: !!R.ippatsu[p] }, queue.slice(1));
    };

    // ---- 宣言 ----
    const openDeclare = (p, kind, hand8, from, tile, t, ctx, others) => {
      st.win = { p, kind, from, tile, hand8, riichi: !!st.riichi[p], ctx: { ikinari: !!ctx.ikinari, ippatsu: !!ctx.ippatsu }, others: others || [], noBack: !!ctx.noBack };
      begin('declare', t, lim('declare'));
    };
    const doraCount = (hand8, id) => (id == null ? 0 : hand8.filter((x) => letter(x) !== J.WILD && letter(x) === letter(id)).length);
    /** 宣言を判定に回す（§9.5 ①） */
    const evaluate = (parsed, t, auto) => {
      const w = st.win;
      w.decl = parsed; w.auto = !!auto;
      w.status = parsed.words.map((x) => J.wordStatus(dict, family, x));
      w.autoYaku = J.autoYaku(parsed.words, { family, ikinari: w.ctx.ikinari, ippatsu: w.ctx.ippatsu });
      const items = [];
      w.status.forEach((s, i) => { if (s === 'vote') items.push('w' + i); });
      for (const c of ['hitokoto', 'isshoku', 'shimo', 'shimoAll']) if (parsed.claims[c]) items.push(c);
      w.items = items;
      if (!items.length) { settleWin(t, {}); return; }
      begin('vote', t, lim('vote'));
    };
    const settleWin = (t, passed) => {
      const w = st.win, d = w.decl;
      const failWord = w.items.some((it) => /^w\d$/.test(it) && !passed[it]);
      if (failWord) { cancelWin(t, PEN.word, 'word'); return; }
      const yaku = w.autoYaku.concat(['hitokoto', 'isshoku', 'shimo', 'shimoAll'].filter((c) => w.items.includes(c) && passed[c]));
      const sc0 = J.score(d.shape, yaku, w.riichi, 0, 0);
      if (!sc0.ok) { cancelWin(t, PEN.bind, 'bind'); return; }
      const dora = doraCount(w.hand8, st.dora), ura = doraCount(w.hand8, st.ura);
      const sc = J.score(d.shape, yaku, w.riichi, dora, ura);
      const pay = {};
      if (w.kind === 'tsumo') { for (const q of P) if (q !== w.p) pay[q] = sc.total; }
      else pay[w.from] = sc.total;
      let got = 0;
      for (const q of Object.keys(pay)) { st.points[q] -= pay[q]; got += pay[q]; }
      st.points[w.p] += got;
      // 手を倒す（局は終わり）
      st.hands[w.p] = w.hand8.slice(); if (w.kind === 'tsumo') st.drawn = null;
      st.result = {
        k: st.k, draw: false, p: w.p, kind: w.kind, from: w.from || null, tile: w.tile, words: d.words, show: d.show, lens: d.lens, order: d.order,
        shape: d.shape.key, yaku, rows: sc.rows, total: sc.total, yakuman: sc.yakuman, dora: st.dora, ura: st.ura, doraN: dora, uraN: ura, pay, passed, items: w.items, theme: d.claims.isshoku || null, auto: w.auto,
      };
      st.results.push(st.result);
      begin('score', t, lim('score'));
    };
    /** 取り消し（§9.5）。pen: 罰の点（0 もある） */
    const cancelWin = (t, pen, why) => {
      const w = st.win;
      if (pen) st.points[w.p] -= pen;
      st.events.push({ k: st.k, t, kind: 'cancel', p: w.p, pen, why, win: w.kind });
      if (w.kind === 'tsumo') resumeTurn(t, true);
      else afterRon(t);
    };
    /** もどる（1手番に1回。U4）。ツモなら同じ人の手番へ（次のあがりではもどれない） */
    const backWin = (t) => {
      const w = st.win;
      st.events.push({ k: st.k, t, kind: 'back', p: w.p, win: w.kind });
      if (w.kind === 'tsumo') { resumeTurn(t, false); st.backUsed = true; }
      else afterRon(t);
    };
    /** ロンの取り消し・もどる: 同時にロンした次の人がいれば宣言を移す。いなければ捨てた人の次の人の手番（U4） */
    const afterRon = (t) => {
      const w = st.win;
      if (w.others.length) openRon(w.others, t);
      else beginTurn(st.seat[w.from] + 1, t, false);
    };
    const omakase = (t) => {
      const w = st.win;
      const ids = w.hand8.slice().sort((a, b) => a - b);
      const b = J.best(dict, family, ids.map(letter), { ikinari: w.ctx.ikinari, ippatsu: w.ctx.ippatsu, riichi: w.riichi });
      if (!b) { cancelWin(t, 0, 'none'); return; }
      evaluate(parseDecl(declOf(ids, b.words), w.hand8), t, true);
    };

    // ---- 投票 ----
    const voters = () => P.filter((p) => p !== st.win.p);
    const voteOf = (p) => {
      const v = voteRec[st.k] && voteRec[st.k][st.n] && voteRec[st.k][st.n][p];
      if (!v || typeof v.t !== 'number' || v.t < st.start || (st.limit != null && v.t >= st.start + st.limit) || !v.items || typeof v.items !== 'object') return null;
      const items = {};
      for (const it of st.win.items) items[it] = v.items[it] === true;
      return { items, t: v.t };
    };
    const voteClose = () => {
      let mx = -Infinity;
      for (const p of voters()) { const v = voteOf(p); if (!v) return null; mx = Math.max(mx, v.t); }
      return mx;
    };
    const finishVote = (t) => {
      const vs = voters(), passed = {}, tally = {};
      for (const it of st.win.items) {
        let yes = 0;
        for (const p of vs) { const v = voteOf(p); if (v && v.items[it]) yes += 1; }
        tally[it] = yes; passed[it] = yes * 2 >= vs.length;
      }
      st.win.tally = tally; st.win.votes = {};
      for (const p of vs) { const v = voteOf(p); if (v) st.win.votes[p] = v.items; }
      settleWin(t, passed);
    };

    /** 時刻 t までに、記録なしで締まる場面（ロンの受付・投票の早締め）を進める */
    const settle = (t) => {
      for (let g = 0; g < 4; g++) {
        if (st.phase === 'ron') {
          const c = st.start + st.limit;
          if (c > t) return;
          closeRon(c);
        } else if (st.phase === 'vote') {
          const c = voteClose();
          if (c == null || c > t) return;
          finishVote(c);
        } else return;
      }
    };
    const mark = () => markOf(st);

    startRound(0, meta.createdAt);
    for (let k = 0; k < NP && st.phase !== 'final'; k++) {
      if (st.k !== k) break;
      for (const a of logArr(logs[k])) {
        if (!a || typeof a !== 'object' || typeof a.t !== 'number' || !KINDS.includes(a.k)) continue;
        settle(a.t);
        if (st.k !== k || st.phase === 'final') break;
        const m = mark();
        if (a.f !== m) continue;
        if (a.k === 'to') {
          if (st.limit == null || a.t < st.start + st.limit) continue;
          if (st.phase === 'turn') discard(pidAt(st.turn), st.drawn, false, a.t, true); // 時間切れの自動の捨て
          else if (st.phase === 'declare') omakase(a.t);
          else if (st.phase === 'vote') finishVote(a.t);
          else if (st.phase === 'score') startRound(st.k + 1, a.t);
          continue;
        }
        if (!isP(a.p)) continue; // 観戦者の記録は to 以外無視
        const inTime = st.limit == null || a.t < st.start + st.limit;
        if (st.phase === 'turn') {
          if (a.p !== pidAt(st.turn) || a.t < st.start || !inTime) continue;
          if (a.k === 'disc' && validDisc(a.p, a.tile)) discard(a.p, a.tile, a.riichi === true, a.t);
          else if (a.k === 'win' && !st.noWin) {
            const p = a.p;
            openDeclare(p, 'tsumo', st.hands[p].concat([st.drawn]), null, st.drawn, a.t, { ikinari: R.turnsTaken[p] === 1, ippatsu: R.ippatsu[p] === 'turn', noBack: !!st.backUsed });
          }
        } else if (st.phase === 'ron') {
          if (a.k === 'ron' && a.p !== R.lastDisc.p && a.t >= st.start && a.t < st.start + st.limit && !st.rons.includes(a.p)) st.rons.push(a.p);
        } else if (st.phase === 'declare') {
          if (a.p !== st.win.p || a.t < st.start || !inTime) continue;
          if (a.k === 'decl') { const parsed = parseDecl(a.decl, st.win.hand8); if (parsed) evaluate(parsed, a.t, false); }
          else if (a.k === 'back' && !st.win.noBack) backWin(a.t);
        } else if (st.phase === 'score') {
          if (a.k === 'next' && a.t >= st.start) startRound(st.k + 1, a.t);
        }
      }
      settle(typeof now === 'number' ? now : -Infinity);
      // 投票の早締めは記録だけで決まる
      if (st.phase === 'vote') settle(Infinity);
    }

    if (R && st.phase !== 'final') st.wallLeft = wallLeft();
    if (st.phase === 'vote') for (const p of voters()) st.voted[p] = !!voteOf(p);
    return finish(st);
  }

  function markOf(st) {
    if (st.phase === 'score') return 'score:' + st.k;
    if (st.phase === 'final') return 'final';
    return st.phase + ':' + st.k + ':' + st.n;
  }
  function finish(st) {
    st.mark = markOf(st);
    st.deadline = !st.stopped && st.limit != null ? st.start + st.limit : null;
    return st;
  }

  /** 最終の順位（同じ点は同じ順位、並びは席順） */
  function standings(st) {
    const list = st.players.map((p, i) => ({ pid: p, total: st.points[p], seat: i })).sort((a, b) => b.total - a.total || a.seat - b.seat);
    let place = 0;
    list.forEach((x, i) => { if (i === 0 || x.total !== list[i - 1].total) place = i + 1; x.place = place; });
    const top = list.length ? list[0].total : 0;
    return { list, winners: list.filter((x) => x.total === top).map((x) => x.pid) };
  }

  /** 殿堂の判定（D7）。votes: hallVotes/k の {pid:{t}}。押せる人＝対局者のうちあがった人以外 */
  function hallStatus(st, k, votes) {
    const r = st.results.find((x) => x.k === k && !x.draw);
    if (!r) return { count: 0, eligible: 0, made: false };
    const eligible = st.players.filter((p) => p !== r.p);
    const count = eligible.filter((p) => votes && votes[p]).length;
    return { count, eligible: eligible.length, made: eligible.length > 0 && count * 2 >= eligible.length };
  }

  const api = { ENGINE_VER, MIN_PLAYERS, MAX_PLAYERS, START_POINTS, LIMIT, KINDS, PEN, lcg, wallOf, dealRound, familyTiles, badMeta, parseDecl, declOf, logArr, replay, markOf, standings, hallStatus };
  if (isNode) module.exports = api;
  else root.MJE = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
