// 公開ファイルの検査: 外部参照なし・script の構文・ホームへ戻るリンク
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const bad = html.match(/\s(src|href)=["']?(https?:)?\/\/[^"'\s>]+/gi) || [];
if (bad.length) { console.error('外部参照があります:', bad); process.exit(1); }
if (/@import|url\(\s*["']?https?:/i.test(html)) { console.error('CSS に外部参照があります'); process.exit(1); }
if (!/<a class="home" href="\/"/.test(html)) { console.error('ホームへ戻るリンク（🏠）がありません'); process.exit(1); }
if (/\/\*__[A-Z]+__\*\//.test(html)) { console.error('埋め込まれていない部品の印が残っています'); process.exit(1); }
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
if (scripts.length < 4) { console.error('script の数が少なすぎます: ' + scripts.length); process.exit(1); }
scripts.forEach((s, i) => new vm.Script(s, { filename: 'script' + i }));
console.log('check_html: OK（外部参照なし、script ' + scripts.length + ' 個の構文OK）');
// 埋め込んだ辞書が words.json と同じ判定になる（言葉・名詞・長さごとの並び）
{
  const J = require('../src/judge.js');
  const ctx = { window: {} };
  const ws = scripts.find((s) => s.includes('window.MJ_WORDS'));
  if (!ws) { console.error('辞書が埋め込まれていません'); process.exit(1); }
  vm.runInNewContext(ws, ctx);
  const words = ctx.window.MJ_WORDS.split(',').map((x) => (x.charAt(0) === '!' ? { tiles: x.slice(1), pos: 'noun' } : { tiles: x, pos: '' }));
  const a = J.buildDict({ words }), b = J.buildDict(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'words.json'), 'utf8')));
  const same = a.words.size === b.words.size && [...a.words].every((w) => b.words.has(w)) && a.nouns.size === b.nouns.size && [...a.nouns].every((w) => b.nouns.has(w)) && a.byLen.every((l, i) => l.join(',') === b.byLen[i].join(','));
  if (!same) { console.error('埋め込んだ辞書が words.json と違います'); process.exit(1); }
  if (!/JMdict/.test(html) || !/EDRDG/.test(html) || !/CC BY-SA/.test(html)) { console.error('辞書の出典表記（JMdict / EDRDG、CC BY-SA）がありません'); process.exit(1); }
  console.log('check_html: 辞書 ' + words.length + '語を埋め込み（words.json と同じ判定）・出典表記あり');
}
