// 実験 51: チビキャラに 変身（モード）。model.json の twin = { "model": "<チビのモデルの名前>" } が あるときだけ、js/avatar.js が 読み込む（無ければ 何もしない = 前と同じ）。
//
// 作り: エンジンは 1 体だけを 読む 作りなので、チビの モデルは、同じ ページを もう 1 枚（iframe。URL の twin=child）重ねて 動かす。
//   - 入力（マウス・声の口・表情・カメラの向き・映し方・髪の色）は、子が、親の 値（window.__twin）を 毎コマ 読む（js/avatar.js の twinPull）。
//   - 見えていない 方は、描かない（親 = skipDraw。子 = __twin.show が false の 間は 1 コマを まるごと 休む）。
//   - 変身の 光は、キャラ自身の 絵を 白く 光らせる（CSS の filter。キャラの 外に 絵を 足さない）。白い シルエットに なった 一瞬に、2 体を 入れ替える
//     （つぶし・伸ばしは、入れ替えの 速い 動きの 間だけ）。
//
// 使い方（js/avatar.js から）:
//   const T = setupTwin({ name, q, view, feed, busy, setSkip, anchor, onArrive, after });   // after: これが済んでから、先読みを始める（手の絵の読み込み。無ければ、すぐ）
//   T.toggle()・T.set(true|false)（出せないときは false）・T.locked()（チビの間・変身の途中 = 手と 演技を 出さない）・T.state()
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const ss = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const lerp = (a, b, t) => a + (b - a) * t;

export function setupTwin({ name, q, view, feed, busy, setSkip, anchor, onArrive, after }) {
  // 時間（秒）: 光る（タメ）→ 入れ替え（ヒュンっ）→ はずむ → 色が 戻る。URL の tw_glow=・tw_swap=・tw_pop=・tw_fade= で 試せる
  const D = { glow: 0.34, swap: 0.15, pop: 0.3, fade: 0.42 };
  for (const k of Object.keys(D)) if (q.has('tw_' + k)) D[k] = Math.max(0.02, +q.get('tw_' + k));
  const TOTAL = () => D.glow + D.swap + Math.max(D.pop, D.fade);
  const S = { chibi: false, tr: null, ready: false, failed: false, want: null };
  let ifr = null;

  function make() {
    if (ifr) return;
    ifr = document.createElement('iframe');
    ifr.id = 'twin'; ifr.title = 'ちびキャラ'; ifr.setAttribute('aria-hidden', 'true'); ifr.tabIndex = -1;
    Object.assign(ifr.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', border: '0', pointerEvents: 'none', visibility: 'hidden', background: 'transparent', transformOrigin: '50% 100%' });
    const p = new URLSearchParams({ model: name, twin: 'child', ui: '0', bg: 'transparent', clip: '0', hands: '0' });   // 実験 52: チビは 演技と 表情だけ（手と マイクは 出さない）
    for (const k of ['seed', 'hair']) if (q.has(k)) p.set(k, q.get(k));
    ifr.src = location.pathname + '?' + p.toString();
    view.after(ifr);
    // 読み込みが進んでいる間は、待つ（前は、30 秒で打ち切っていた。チビの絵は 10 MB ほどあり、回線の遅い所では、読み込みの途中で「読めません」になった）。
    // あきらめるのは、絵が読めなかったとき（重ねた側のページの __loading.err）と、60 秒のあいだ 1 枚も進まなかったときだけ
    let seenN = -1, seenT = performance.now();
    const wait = () => {
      let ok = false, ld = null;
      try { ok = !!(ifr.contentWindow && ifr.contentWindow.__ready); ld = (ifr.contentWindow && ifr.contentWindow.__loading) || null; } catch (e) { ok = false; }
      if (ok) { S.ready = true; if (S.want !== null) { const w = S.want; S.want = null; if (w.now) jump(w.to); else set(w.to); } return; }
      const now = performance.now();
      if (ld && ld.n !== seenN) { seenN = ld.n; seenT = now; S.prog = ld.total ? ld.n / ld.total : 0; show(); }
      if ((ld && ld.err) || now - seenT > 60000) { S.failed = true; console.warn('ちびキャラの モデル（' + name + '）を 読み込めませんでした'); show(); return; }
      setTimeout(wait, 60);
    };
    wait();
  }
  view.style.transformOrigin = '50% 100%';

  // 1 体ぶんの 見え方: w = 白さ（0〜1）・a = 見える 割合・sx, sy = 横・縦の 倍率・g = 外へ にじむ 光（0〜1）
  function paint(el, w, a, sx, sy, g) {
    if (a <= 0.001) { el.style.opacity = '0'; el.style.filter = ''; el.style.transform = ''; return; }
    el.style.opacity = a >= 0.999 ? '' : a.toFixed(3);
    const f = [];
    if (w > 0.002) f.push('contrast(' + (1 - w).toFixed(3) + ') brightness(' + (1 + w).toFixed(3) + ')');
    if (g > 0.01) f.push('drop-shadow(0 0 ' + (6 + 26 * g).toFixed(1) + 'px rgba(255,246,214,' + (0.85 * g).toFixed(3) + '))');
    el.style.filter = f.join(' ');
    el.style.transform = Math.abs(sx - 1) > 1e-4 || Math.abs(sy - 1) > 1e-4 ? 'scale(' + sx.toFixed(4) + ',' + sy.toFixed(4) + ')' : '';
  }
  function rest() {   // 変身して いない ときの 置き方
    const A = view, B = ifr;
    for (const el of [A, B]) if (el) { el.style.opacity = ''; el.style.filter = ''; el.style.transform = ''; }
    A.style.visibility = S.chibi ? 'hidden' : '';
    if (B) B.style.visibility = S.chibi ? 'visible' : 'hidden';
    feed.show = S.chibi; setSkip(S.chibi);
    document.body.classList.remove('twin-chibi');   // 実験 52: チビの間は、演技は 出る（手の ボタンは、avatar.js が うすくする）
    show();
  }
  function jump(to) { S.chibi = !!to; S.tr = null; rest(); }

  // 変身の 1 コマ。u = 始まってからの 秒。from = 今 見えている 方・to = 出てくる 方。small = チビへ（true）か、もとへ（false）か
  function pose(u, from, to, small) {
    const t1 = D.glow, t2 = t1 + D.swap;
    if (u < t1) {   // 光る: 色が 白く 抜けていく。体は ほんの 少しだけ ふくらむ（タメ）
      const k = u / t1, w = k * k * (3 - 2 * k);
      paint(from, w, 1, 1 + 0.03 * w, 1 + 0.03 * w, w);
      paint(to, 1, 0, 1, 1, 0);
    } else if (u < t2) {   // 入れ替え（ヒュンっ）: 白い シルエットの まま。チビへ = 縦に つぶれる／もとへ = 縦に 伸びる
      const k = (u - t1) / D.swap, e = k * k;
      const fx = small ? lerp(1.03, 1.16, e) : lerp(1.03, 0.9, e), fy = small ? lerp(1.03, 0.7, e) : lerp(1.03, 1.2, e);
      const tx = small ? lerp(0.86, 1.07, k) : lerp(1.12, 0.95, k), ty = small ? lerp(1.3, 0.9, k) : lerp(0.76, 1.07, k);
      paint(from, 1, 1 - ss(0.25, 0.85, k), fx, fy, 1);
      paint(to, 1, ss(0.15, 0.75, k), tx, ty, 1);
    } else {   // はずんで 落ち着く（1 回だけ）・色が 戻る
      const v = u - t2, k = clamp(v / D.pop, 0, 1);
      const amp = (1 - k) * (1 - k) * Math.cos(k * Math.PI * 1.5);   // 1 → 0。途中で 1 回だけ 反対へ 行く
      const tx = 1 + (small ? 0.07 : -0.05) * amp, ty = 1 + (small ? -0.1 : 0.07) * amp;
      const w = 1 - ss(0.06, D.fade, v);
      paint(from, 1, 0, 1, 1, 0);
      paint(to, w, 1, tx, ty, w);
    }
  }
  function tick(now) {
    const T = S.tr; if (!T) return;
    const u = (now - T.t0) / 1000;
    const A = view, B = ifr, from = T.to ? A : B, to = T.to ? B : A;
    if (!T.kicked && u >= D.glow + D.swap) { T.kicked = true; if (T.to) { try { const k = ifr.contentWindow.__twinKick; if (k) k(); } catch (e) { /* 子が 無くても 続ける */ } } else if (onArrive) onArrive(); }
    if (u >= TOTAL()) { S.chibi = T.to; S.tr = null; rest(); return; }
    pose(u, from, to, T.to);
    requestAnimationFrame(tick);
  }
  function set(to) {
    to = !!to;
    if (S.failed || S.tr) return false;
    if (to === S.chibi) return true;
    if (busy()) return false;   // 手・演技・マイクで歌う の 最中は 変身しない（実験 49 の 決まりと 同じ 考え方: 画面ごと 変わる 演出と 手は 重ねない）
    if (!S.ready) { make(); S.want = { to, now: false }; show(); return true; }
    S.want = null;
    S.tr = { t0: performance.now(), to, kicked: false };
    view.style.visibility = ''; ifr.style.visibility = 'visible';
    feed.show = true; setSkip(false);   // 変身の 間は、2 体とも 描く
    pose(0, to ? view : ifr, to ? ifr : view, to);
    document.body.classList.add('twin-chibi');   // 変身の 途中から、手と 演技の ボタンを うすく
    show();
    requestAnimationFrame(tick);
    return true;
  }

  // ---- ボタン（演技の 行の 下）
  let btn = null;
  function show() {
    if (!btn) return;
    const on = S.chibi || (S.tr && S.tr.to) || (S.want && S.want.to);
    btn.classList.toggle('on', !!on);
    btn.firstChild.textContent = S.failed ? 'ちびキャラ（読めません）' : S.want && !S.ready ? '準備中…' + (S.prog > 0 ? ' ' + Math.round(S.prog * 100) + '%' : '') : on ? 'もとに戻る' : 'ちびキャラに変身';
    btn.disabled = S.failed;
  }
  if (anchor && anchor.parentNode) {
    const head = document.createElement('h2'); head.id = 'twinh'; head.textContent = '変身';
    const row = document.createElement('div'); row.className = 'row'; row.id = 'twinrow';
    btn = document.createElement('button'); btn.id = 'twinbtn'; btn.appendChild(document.createTextNode(''));
    const kb = document.createElement('kbd'); kb.textContent = 'O'; btn.appendChild(kb);
    btn.title = 'キーの O でも 切り替えられます。チビの間は、演技と 表情だけ（手と マイクは 出ません）';
    btn.addEventListener('click', () => set(!(S.chibi || (S.want && S.want.to))));
    row.appendChild(btn);
    anchor.parentNode.insertBefore(row, anchor.nextSibling); anchor.parentNode.insertBefore(head, row);
    show();
  }

  // 読み込み: 止めた絵（sim=）の 撮影では 読まない（前と 同じ 絵・同じ 速さ）。ふだんは、画面が 出て 少し してから 先に 読んでおく（最初の 変身を 待たせない）
  if (q.get('chibi') === '1') { make(); S.want = { to: true, now: true }; }
  else if (!q.has('sim')) {   // 読み込みの 瞬間は 画面が 一瞬 重くなるので、演技・手の 最中を 避ける: 何も していない 時間が 4 秒 続いてから（URL の tw_idle= 秒）
    const IDLE = q.has('tw_idle') ? Math.max(0, +q.get('tw_idle')) * 1000 : 4000;
    let t0 = performance.now(), go = !after;   // 先読みは、手の絵がそろってから（回線を取り合って、手のボタンが使えるまでを遅らせない。押されたときは、待たずに読む）
    if (after) after.then(() => { go = true; }, () => { go = true; });
    const iv = setInterval(() => {
      if (ifr) { clearInterval(iv); return; }
      if (busy() || !go) t0 = performance.now();
      else if (performance.now() - t0 >= IDLE) { clearInterval(iv); make(); }
    }, 250);
  }

  return {
    set, toggle: () => set(!(S.chibi || (S.want && S.want.to))),
    kid: () => { try { return ifr ? ifr.contentWindow : null; } catch (e) { return null; } },   // 実験 52
    locked: () => S.chibi || !!S.tr || !!(S.want && S.want.to),
    state: () => ({ chibi: S.chibi, moving: !!S.tr, ready: S.ready, failed: S.failed }),
    D,
  };
}
