/* ひらがな麻雀: Firebase ルール・記録の読み書き・進行の当番（仕様 docs/01_spec.md §4・§5・§9.8）
 * 進行の計算は engine.js、判定は judge.js、通信の部品は famnet.js。ブラウザでは window.GAME、Node では module.exports。 */
(function (root) {
  'use strict';
  const isNode = typeof module !== 'undefined' && module.exports;
  const F = isNode ? require('./famnet.js') : root.FAMNET;
  const E = isNode ? require('./engine.js') : root.MJE;
  const J = isNode ? require('./judge.js') : root.MJJ;
  const ID = 'mahjong'; // Firebase 上の置き場所 {家族キー}/mahjong （台帳 games.json の id と同じ）
  const FAMILY_MAX = 20, NAME_MAX = 8, STAMPS = ['うまい', 'ずるい', 'えー', 'なるほど', 'はやく', 'どんまい'], STAMP_N = 30;
  const VOTE_ITEMS = ['w0', 'w1', 'w2', 'w3', 'hitokoto', 'isshoku', 'shimo', 'shimoAll'];

  /** Firebase ルール（{家族キー}/mahjong の部分）。共通の道具（ゲーム仕様書/tools/make_rules.cjs）が全ゲーム分にまとめる */
  function rules(fk) {
    const base = fk + '/' + ID;
    const cur = "root.child('" + base + "/current').val() === $tid";
    const open = "!root.child('" + base + "/tables/' + $tid + '/after').exists()";
    const once = (extra) => '!data.exists() && ' + cur + ' && ' + open + (extra ? ' && ' + extra : '');
    const tNow = "newData.child('t').val() === now";
    const str = (p, max) => "newData.child('" + p + "').isString() && newData.child('" + p + "').val().length <= " + max;
    const optStr = (p, max) => "(!newData.child('" + p + "').exists() || (" + str(p, max) + '))';
    const enumOf = (p, vals) => '(' + vals.map((v) => "newData.child('" + p + "').val() === " + JSON.stringify(v)).join(' || ') + ')';
    const kOk = '$k.matches(/^[0-4]$/)'; // 局は 0〜4（RTDB の正規表現で {n,m} を使わない）
    const isBool = { '.validate': 'newData.isBoolean()' };
    const isTile = { '.validate': 'newData.isNumber() && newData.val() >= 0 && newData.val() <= 233' };
    /** 決まった子だけを許す（ほかの子は拒否） */
    const only = (names, extra) => { const o = {}; for (const n of names) o[n] = { '.validate': true }; o.$other = { '.validate': false }; return Object.assign(o, extra || {}); };
    const listOf = (keys, leaf) => { const o = {}; for (const k of keys) o[k] = leaf; o.$other = { '.validate': false }; return o; };
    const famList = { '.validate': "!newData.child('" + FAMILY_MAX + "').exists()", $i: { '.validate': "$i.matches(/^1?[0-9]$/) && newData.isString() && newData.val().length >= 1 && newData.val().length <= 16" } };
    const num8 = ['0', '1', '2', '3', '4', '5', '6', '7'];
    const decl = Object.assign({ '.validate': "newData.hasChildren(['order','shape'])" }, only([], {
      order: Object.assign({ '.validate': "newData.child('7').exists()" }, listOf(num8, isTile)),
      shape: Object.assign({ '.validate': "newData.child('0').exists()" }, listOf(['0', '1', '2', '3'], { '.validate': 'newData.isNumber() && newData.val() >= 1 && newData.val() <= 8' })),
      wild: { $id: { '.validate': "$id.matches(/^[0-9]+$/) && $id.length <= 3 && newData.isString() && newData.val().length >= 1 && newData.val().length <= 2" } },
      kana: { $id: { '.validate': "$id.matches(/^[0-9]+$/) && $id.length <= 3 && newData.isString() && newData.val().length >= 1 && newData.val().length <= 2" } },
      claims: only([], { hitokoto: isBool, shimo: isBool, shimoAll: isBool, isshoku: { '.validate': 'newData.isString() && newData.val().length >= 1 && newData.val().length <= 24' } }),
    }));
    const pCount = (i) => "newData.child('players/" + i + "').exists() === newData.child('seeds/" + i + "').exists()";
    return {
      presence: { $pid: Object.assign({ '.write': true, '.validate': "newData.hasChildren(['name','lastSeen']) && " + str('name', 12) + " && newData.child('lastSeen').isNumber() && " + optStr('icon', 20) }, only(['name', 'lastSeen', 'icon'])) },
      settings: Object.assign({ '.write': true }, only([], { family: famList, untimed: isBool })),
      current: {
        '.write': '!data.exists() || !newData.exists()',
        '.validate': "newData.isString() && root.child('" + base + "/tables/' + newData.val() + '/meta').exists()",
      },
      // 殿堂（作るのは current のゲームの分だけ。消すのは自由。本人だけ消せるのは画面で守る §9.8）
      hall: {
        $key: Object.assign({
          '.write': '!data.exists() || !newData.exists()',
          '.validate': "$key.matches(/^[a-z0-9_]+$/) && $key.length >= 4 && $key.length <= 60 && newData.hasChildren(['tid','k','words','name','by','yaku','points','votes','t']) && root.child('" + base + "/current').val() === newData.child('tid').val() && " +
            str('tid', 40) + " && newData.child('k').isNumber() && " + str('words', 60) + ' && ' + str('name', 24) + ' && ' + str('by', 40) + ' && ' + str('yaku', 120) +
            " && newData.child('points').isNumber() && newData.child('votes').isNumber() && " + tNow,
        }, only(['tid', 'k', 'words', 'name', 'by', 'yaku', 'points', 'votes', 't'])),
      },
      tables: {
        $tid: {
          '.write': '!newData.exists()', // テーブルごと消す（中止・片付け）だけ
          meta: Object.assign({
            '.write': '!data.exists()',
            '.validate': "newData.hasChildren(['players','names','host','seeds','ver','createdAt']) && newData.child('players/1').exists() && !newData.child('players/" + E.MAX_PLAYERS + "').exists() && " +
              [0, 1, 2, 3, 4, 5].map(pCount).join(' && ') + " && newData.child('host').isString() && newData.child('ver').isNumber() && newData.child('createdAt').val() === now",
          }, only(['players', 'names', 'icons', 'host', 'ver', 'createdAt'], {
            untimed: isBool,
            seeds: { $i: { '.validate': 'newData.isNumber() && newData.val() >= 0' } },
            family: famList,
          })),
          log: {
            $k: {
              $i: Object.assign({
                '.write': once(kOk + " && $i.matches(/^a[0-9]+$/) && $i.length <= 6"),
                '.validate': "newData.hasChildren(['p','k','f','t']) && " + tNow + ' && ' + str('p', 40) + ' && ' + enumOf('k', E.KINDS) + ' && ' + str('f', 24),
              }, only(['p', 'k', 'f', 't'], { tile: isTile, riichi: isBool, decl })),
            },
          },
          votes: {
            $k: {
              $n: {
                $pid: Object.assign({
                  '.write': once(kOk + " && $n.matches(/^[0-9]+$/) && $n.length <= 4"),
                  '.validate': "newData.hasChildren(['items','t']) && " + tNow,
                }, only(['t'], { items: listOf(VOTE_ITEMS, isBool) })),
              },
            },
          },
          stamps: { $k: { $pid: { $n: Object.assign({ '.write': once(kOk + " && $n.matches(/^[12]?[0-9]$/)"), '.validate': "newData.hasChildren(['s','t']) && " + enumOf('s', STAMPS.map((_, i) => i)) + ' && ' + tNow }, only(['s', 't'])) } } },
          // 殿堂入り！（1人1回）と、殿堂に書いた印。after のあとも current のあいだは書ける
          hallVotes: { $k: { $pid: Object.assign({ '.write': '!data.exists() && ' + cur + ' && ' + kOk, '.validate': "newData.hasChildren(['t']) && " + tNow }, only(['t'])) } },
          hallMade: { $k: Object.assign({ '.write': '!data.exists() && ' + cur + ' && ' + kOk, '.validate': "newData.hasChildren(['t']) && " + tNow }, only(['t'])) },
          after: Object.assign({
            '.write': '!data.exists() && ' + cur,
            '.validate': "newData.hasChildren(['k','by','t']) && " + tNow + ' && ' + enumOf('k', ['lobby', 'again']) + " && newData.child('by').isString()",
          }, only(['k', 'by', 't'])),
          $other: { '.validate': false },
        },
      },
      $other: { '.validate': false },
    };
  }

  // ---- 木を読む ----
  const arr = (v) => F.asArray(v);
  const byK = (o) => { const out = {}; if (o && typeof o === 'object') for (const k of Object.keys(o)) if (/^[0-4]$/.test(k) && o[k]) out[Number(k)] = o[k]; return out; };
  /** DB の tables/{tid} を整える。meta が無ければ null */
  function parseTable(tid, raw) {
    if (!raw || !raw.meta) return null;
    const m = raw.meta;
    const meta = { players: arr(m.players), names: m.names || {}, icons: m.icons || {}, host: m.host, seeds: arr(m.seeds), family: arr(m.family), ver: m.ver, createdAt: m.createdAt };
    if (m.untimed === true) meta.untimed = true;
    const log = {};
    for (const [k, v] of Object.entries(byK(raw.log))) log[k] = F.seq(v, 'a').map(normAct);
    return { id: tid, meta, log, votes: byK(raw.votes), stamps: byK(raw.stamps), hallVotes: byK(raw.hallVotes), hallMade: byK(raw.hallMade), after: raw.after || null };
  }
  /** RTDB が配列を {0:…} で返しても読めるように宣言を整える */
  function normAct(a) {
    if (!a || !a.decl) return a;
    const d = a.decl;
    return Object.assign({}, a, { decl: Object.assign({}, d, { order: arr(d.order), shape: arr(d.shape) }) });
  }
  /** 木から今のテーブルと状態。table が null なら待合室。now はロンの受付を締めるかどうかだけに使う */
  function derive(tree, dict, now) {
    const tid = tree && tree.current;
    const table = tid && tree.tables ? parseTable(tid, tree.tables[tid]) : null;
    if (!table) return { table: null, st: null, verMismatch: false };
    if (table.meta.ver !== E.ENGINE_VER) return { table, st: null, verMismatch: true };
    return { table, st: E.replay(table.meta, table, dict, now), verMismatch: false };
  }
  /** カタカナをひらがなに（家族の名前の入力。§9.7） */
  const toHira = (s) => String(s || '').replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
  /** 待合室の家族の名前（ひらがな）。牌の字にして1〜8字・牌の字だけ・重複なし */
  function cleanFamily(list) {
    const out = [], seen = new Set();
    for (const s of arr(list)) {
      if (typeof s !== 'string') continue;
      const v = toHira(s.trim()); const t = J.toTiles(v);
      if (!v || Array.from(v).length > NAME_MAX || !Array.from(t).every((c) => J.LETTERS.includes(c)) || seen.has(t)) continue;
      seen.add(t); out.push(v);
      if (out.length >= FAMILY_MAX) break;
    }
    return out;
  }
  /** 家族の名前として登録できるか。できなければ理由 */
  function familyError(s, list) {
    const v = toHira(String(s || '').trim());
    if (!v) return '名前を入れてください';
    if (!/^[ぁ-ゖー]+$/.test(v)) return 'ひらがなで入れてください';
    if (Array.from(v).length > NAME_MAX) return NAME_MAX + '文字までです';
    const t = J.toTiles(v);
    if (!Array.from(t).every((c) => J.LETTERS.includes(c))) return '「を」など牌に無い字は使えません';
    if (cleanFamily(list).some((x) => J.toTiles(x) === t)) return 'もう登録されています';
    if (cleanFamily(list).length >= FAMILY_MAX) return FAMILY_MAX + '人までです';
    return null;
  }
  const cut = (s, n) => Array.from(String(s)).slice(0, n).join('');
  /** 殿堂に残す1件 */
  function hallEntry(table, st, k) {
    const r = st.results.find((x) => x.k === k && !x.draw);
    const hv = table.hallVotes[k] || {};
    return {
      tid: table.id, k, words: cut(r.show.join(' '), 40), name: cut(st.names[r.p] || '', 12), by: r.p,
      yaku: cut(r.rows.filter((x) => x.key !== 'shape').map((x) => (x.key === 'isshoku' && r.theme ? r.theme + '一色' : x.name)).join('・') || r.lens.join('・'), 80),
      points: r.total, votes: E.hallStatus(st, k, hv).count, t: F.SERVER_TIME,
    };
  }

  // ---- 書く（拒否＝他の人が先に書いた → false） ----
  const tryPut = async (db, path, v) => { try { await db.put(path, v); return true; } catch (e) { return F.ignoreDenied(e); } };
  const Actions = {
    presence(db, pid, name, icon) {
      const v = { name: String(name).slice(0, 12), lastSeen: F.SERVER_TIME };
      if (icon) v.icon = String(icon).slice(0, 20);
      return db.put('presence/' + pid, v);
    },
    /** 待合室の設定を書く（家族の名前・時間制限なし U6）。今の設定に patch を重ねて全体を書く */
    setSettings(db, cur, patch) {
      const m = Object.assign({ family: cleanFamily(cur && cur.family), untimed: !!(cur && cur.untimed === true) }, patch || {});
      const v = { family: cleanFamily(m.family) };
      if (m.untimed) v.untimed = true;
      if (!v.family.length) delete v.family;
      return Object.keys(v).length ? db.put('settings', v) : db.remove('settings');
    },
    setFamily: (db, list, cur) => Actions.setSettings(db, cur, { family: list }),
    /**
     * はじめる。online: 参加者 [{pid,name,icon}]。押した人が第1局の親（D5: players[0]）。rnd: 乱数。now: サーバー時刻（片付けの基準）
     * 戻り値: tid（自分が始めた）/ false（先に始められた）
     */
    async start(db, tree, online, pid, rnd, now) {
      const n = online.length;
      if (n < E.MIN_PLAYERS || n > E.MAX_PLAYERS) throw new Error(E.MIN_PLAYERS + '〜' + E.MAX_PLAYERS + '人で遊べます（いま' + n + '人）');
      const cur = tree && tree.current;
      for (const [old, tv] of Object.entries((tree && tree.tables) || {})) {
        const made = tv && tv.meta && typeof tv.meta.createdAt === 'number' ? tv.meta.createdAt : 0;
        if (old !== cur && (now == null || made < now - 60000)) await db.remove('tables/' + old).catch(F.ignoreDenied);
      }
      const me = online.find((p) => p.pid === pid);
      const ordered = (me ? [me] : []).concat(online.filter((p) => p.pid !== pid));
      const players = ordered.map((p) => p.pid);
      const names = {}, icons = {};
      for (const p of ordered) { names[p.pid] = p.name; if (p.icon) icons[p.pid] = p.icon; }
      const seeds = players.map(() => Math.floor(rnd() * 2147483647));
      const meta = { players, names, icons, host: pid, seeds, family: cleanFamily(tree && tree.settings && tree.settings.family), ver: E.ENGINE_VER, createdAt: F.SERVER_TIME };
      if (!meta.family.length) delete meta.family;
      if (tree && tree.settings && tree.settings.untimed === true) meta.untimed = true; // 時間制限なし（U6）
      const tid = F.newId();
      await db.put('tables/' + tid + '/meta', meta);
      let ok = false;
      try { await db.put('current', tid); ok = true; } catch (e) { F.ignoreDenied(e); }
      if (!ok) {
        try {
          const c2 = await db.get('current');
          if (c2 && c2 !== tid && !(await db.get('tables/' + c2 + '/meta'))) { await db.remove('current'); await db.put('current', tid); ok = true; }
        } catch (e) { F.ignoreDenied(e); }
      }
      if (!ok) { await db.remove('tables/' + tid).catch(F.ignoreDenied); return false; }
      return tid;
    },
    /** 記録を局 k の i 番に書く。a: {p, k, f, tile?, riichi?, decl?} */
    act(db, tid, k, i, a) {
      const v = { p: a.p, k: a.k, f: a.f, t: F.SERVER_TIME };
      if (a.tile != null) v.tile = a.tile;
      if (a.riichi) v.riichi = true;
      if (a.decl) v.decl = cleanDecl(a.decl);
      return tryPut(db, 'tables/' + tid + '/log/' + k + '/a' + i, v);
    },
    vote: (db, tid, k, n, pid, items) => tryPut(db, 'tables/' + tid + '/votes/' + k + '/' + n + '/' + pid, { items, t: F.SERVER_TIME }),
    stamp: (db, tid, k, pid, n, s) => tryPut(db, 'tables/' + tid + '/stamps/' + k + '/' + pid + '/' + n, { s, t: F.SERVER_TIME }),
    hallVote: (db, tid, k, pid) => tryPut(db, 'tables/' + tid + '/hallVotes/' + k + '/' + pid, { t: F.SERVER_TIME }),
    /** 殿堂に書く（hall → hallMade の順。hall が先にあれば拒否されるが、印は書く） */
    async writeHall(db, tid, k, entry) {
      const a = await tryPut(db, 'hall/' + tid + '_' + k, entry);
      const b = await tryPut(db, 'tables/' + tid + '/hallMade/' + k, { t: F.SERVER_TIME });
      return a || b;
    },
    removeHall: (db, key) => db.remove('hall/' + key),
    /** 最終結果のあと: k='lobby'／'again'。先に after を書けた1人だけが実行 */
    async after(db, tree, tid, k, pid, online, rnd, now) {
      if (!(await tryPut(db, 'tables/' + tid + '/after', { k, by: pid, t: F.SERVER_TIME }))) return false;
      if ((await db.get('current')) === tid) await db.remove('current');
      if (k === 'lobby') return 'lobby';
      return Actions.start(db, Object.assign({}, tree, { current: null }), online, pid, rnd, now);
    },
    async cleanup(db, tid) {
      if ((await db.get('current')) !== tid) return false;
      await db.remove('current').catch(F.ignoreDenied);
      return true;
    },
    async abort(db, tid) {
      if ((await db.get('current')) !== tid) return false;
      await db.remove('current').catch(F.ignoreDenied);
      await db.remove('tables/' + tid).catch(F.ignoreDenied);
      return true;
    },
  };
  /** 宣言をルールの形にそろえる（空の wild・kana・claims は書かない） */
  function cleanDecl(d) {
    const out = { order: d.order.slice(), shape: d.shape.slice() };
    if (d.wild && Object.keys(d.wild).length) out.wild = Object.assign({}, d.wild);
    if (d.kana && Object.keys(d.kana).length) out.kana = Object.assign({}, d.kana);
    const c = {};
    if (d.claims) { for (const x of ['hitokoto', 'shimo', 'shimoAll']) if (d.claims[x] === true) c[x] = true; if (typeof d.claims.isshoku === 'string' && d.claims.isshoku.trim()) c.isshoku = cut(d.claims.isshoku.trim(), 12); }
    if (Object.keys(c).length) out.claims = c;
    return out;
  }

  /**
   * この端末が今書くべき進行の記録（誰が書いてもよい）。now はサーバー時刻
   * { kind:'to', k, i, f, deadline } / { kind:'hall', k } / { kind:'cleanup' } / null
   * ロンの受付（phase 'ron'）は記録なしで締まるので to を書かない（§9.3）
   */
  const TO_GRACE = 1500, AFTER_STALL = 8000;
  function duty(tree, table, st, now) {
    if (!table || !st || st.stopped) return null;
    if (table.after) return typeof table.after.t === 'number' && now >= table.after.t + AFTER_STALL ? { kind: 'cleanup' } : null;
    if (st.phase !== 'ron' && st.phase !== 'final' && st.deadline != null && now >= st.deadline + TO_GRACE) {
      return { kind: 'to', k: st.k, i: (table.log[st.k] || []).length, f: st.mark, deadline: st.deadline };
    }
    for (const r of st.results) {
      if (r.draw || table.hallMade[r.k]) continue;
      if (E.hallStatus(st, r.k, table.hallVotes[r.k] || {}).made) return { kind: 'hall', k: r.k };
    }
    return null;
  }

  const api = { ID, FAMILY_MAX, NAME_MAX, STAMPS, STAMP_N, VOTE_ITEMS, TO_GRACE, AFTER_STALL, rules, parseTable, derive, toHira, cleanFamily, familyError, hallEntry, cleanDecl, Actions, duty };
  if (isNode) module.exports = api;
  else root.GAME = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
