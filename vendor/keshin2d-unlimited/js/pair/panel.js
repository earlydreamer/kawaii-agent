// ペア配信（2 体表示）の、操作パネルの調整の欄。host.js が、ペアを始めるときに 1 回だけ作る（サブのキャラを選ぶ欄は、index.html にある）。
// env: $・buildSliders（ui.js）・CHOICES・RANGES（layout.js）/ set: 設定の入れ物（ここで書き換える） / on: { changed()（値を変えたとき）, reset()（初期値に戻す） }
export function buildPairPanel(env, set, on) {
  const { $, buildSliders, CHOICES, RANGES } = env;
  const root = $('#pairopts');
  root.hidden = true;
  const pct = (v) => Math.round(v * 100) + '%', cm = (v) => (v > 0 ? '+' : v < 0 ? '−' : '±') + Math.abs(Math.round(v)) + ' cm';
  const syncs = [];   // 設定の値を、画面の部品へ写す関数

  // 2 つから 1 つを選ぶ欄
  const choice = (id, label, key, items) => {
    const row = document.createElement('div'); row.className = 'pairrow';
    const t = document.createElement('span'); t.textContent = label; row.appendChild(t);
    const seg = document.createElement('div'); seg.className = 'seg'; seg.id = id; row.appendChild(seg);
    for (const [v, text, title] of items) {
      const b = document.createElement('button'); b.textContent = text; b.dataset.v = String(v); if (title) b.title = title;
      b.addEventListener('click', () => { set[key] = v; sync(); on.changed(); });
      seg.appendChild(b);
    }
    syncs.push(() => { for (const b of seg.children) b.classList.toggle('on', b.dataset.v === String(set[key])); });
    root.appendChild(row);
  };
  const sliders = (title, items) => {
    if (title) { const h = document.createElement('h3'); h.textContent = title; root.appendChild(h); }
    const list = items.map(([key, label, fmt]) => { const [min, max, def, step] = RANGES[key]; return { key, label, min, max, def, step, fmt }; });
    buildSliders(root, list, set, on.changed);
    syncs.push(() => { for (const s of list) { s.input.value = set[s.key]; s.show(); } });
  };
  const sync = () => { for (const f of syncs) f(); };

  const [R, L] = CHOICES.side, [M, S] = CHOICES.front;
  choice('pairside', 'メインの位置', 'side', [[L, '左'], [R, '右']]);
  choice('pairfront', '手前に出す', 'front', [[M, 'メイン'], [S, 'サブ']]);
  sliders('', [['dist', '2 体の距離', pct]]);
  sliders('メイン', [['mainH', '身長', cm], ['mainS', 'サイズ', pct]]);
  sliders('サブ', [['subH', '身長', cm], ['subS', 'サイズ', pct]]);
  sliders('動き', [['drift', '2 体の体のゆれ（呼吸など）', pct], ['react', 'サブの反応の多さ', pct], ['gaze', 'メインを見つめる多さ', pct]]);
  choice('pairlight', 'サブの描き方', 'light', [[false, 'なめらか'], [true, '軽い', 'サブを描く回数を、1 秒に 30 回に減らします（動きが重いときに）']]);
  const b = document.createElement('button'); b.id = 'pairreset'; b.className = 'wide'; b.textContent = 'ペアの設定をもとに戻す'; b.style.marginTop = '10px';
  b.addEventListener('click', () => { on.reset(); sync(); });
  root.appendChild(b);
  sync();
  return { show: (v) => { root.hidden = !v; } };
}
