// src/app.html に部品を埋め込んで public/index.html（公開する1ファイル）を作る
const fs = require('fs');
const path = require('path');
const read = (p) => fs.readFileSync(path.join(__dirname, p), 'utf8');
/** 辞書（data/words.json）を「牌の字」と名詞の印（!）だけの1行に詰める。順番は原本どおり（判定の決定性のため） */
function wordsPart() {
  const D = JSON.parse(read('data/words.json'));
  const items = D.words.map((w) => {
    if (/[,!]/.test(w.tiles)) throw new Error('辞書に区切りの字が入っています: ' + w.tiles);
    return (/noun/.test(w.pos) ? '!' : '') + w.tiles;
  });
  return 'window.MJ_WORDS = ' + JSON.stringify(items.join(',')) + ';';
}
// 部品を足したら、ここと app.html の /*__名前__*/ を足す
const parts = { ICONS: () => read('src/icons.js'), FAMNET: () => read('src/famnet.js'), WORDS: wordsPart, JUDGE: () => read('src/judge.js'), ENGINE: () => read('src/engine.js'), GAME: () => read('src/game.js') };
let out = read('src/app.html');
for (const [k, f] of Object.entries(parts)) {
  const code = f();
  if (/<\/script/i.test(code)) throw new Error(k + ' に </script が含まれています');
  const mark = '/*__' + k + '__*/';
  if (out.split(mark).length !== 2) throw new Error('テンプレートの ' + mark + ' が1つではありません');
  out = out.replace(mark, () => code);
}
fs.mkdirSync(path.join(__dirname, 'public'), { recursive: true });
fs.writeFileSync(path.join(__dirname, 'public', 'index.html'), out);
console.log('built public/index.html (' + out.length + ' chars)');
