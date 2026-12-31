// ペア配信（2 体表示）の、メインの側。サブを透過の iframe（同じ index.html を role=sub で開いた物）で重ね、2 体の配置を決める。
// ペアを使うときだけ、avatar.js が読み込む（1 体のときは読まない）。設計は docs/PAIR_DESIGN.md の 2・3・5・6 章。
// env: avatar.js の値と関数（$・F（描くときの値）・JS_V・PAIR_URL（URL の pair=）・ST・URLSET（URL の set=）・VIEW・buildSliders・lipNow・model・q・setCrop・setPlace・setTick（毎コマ呼ぶ関数を渡す）・view）
// 返す物: { name（今選んでいるサブ。無ければ空）, ready（2 体で映しているか）, set(名前)（空なら、ペアをやめる）, urlParts()（配信用の URL に入れる値。まだ映っていなければ null） }
const PAIR_KEY = 'keshin2d.pair.v1';
const LOAD_LIMIT = 20000;   // サブの準備を待つ上限（ミリ秒）

export async function createPairHost(env) {
  const { $, F, JS_V, PAIR_URL, ST, URLSET, VIEW, buildSliders, lipNow, model, q, setCrop, setPlace, setTick, view } = env;
  const { CHOICES, G_DEF, RANGES, charPlace, cleanG, cleanSet, diffSet, geoOf, limitG, viewOf } = await import('./layout.js?v=' + JS_V);
  const { buildPairPanel } = await import('./panel.js?v=' + JS_V);
  const msg = (t) => { $('#pairmsg').textContent = t; };

  // ---- 設定と、2 体に共通の画面の枠 G。ブラウザに保存する（ペアを使っているかどうかは、保存しない）
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(PAIR_KEY) || '{}') || {}; } catch (e) { /* 保存が使えない環境では初期値 */ }
  // URL の set= の pair（配信用の URL が作る）は、保存した値より優先する。書いてない項目は、保存した値ではなく初期値（どのブラウザで開いても、同じ見た目にするため）。
  // このときは、ここで変えた設定を保存しない（下の配置 G と同じ約束）
  const urlSet = URLSET.pair && typeof URLSET.pair === 'object' ? URLSET.pair : null;
  const set = cleanSet(urlSet || saved), G = cleanG(saved.G);
  // URL の cx・cy・zoom は、ペアのときは G を表す。このときは、動かした配置を保存しない（1 体のときと同じ約束）
  const fixedG = q.has('cx') || q.has('cy') || q.has('zoom');
  const G0 = fixedG ? cleanG({ cx: q.num('cx') ?? G_DEF.cx, cy: q.num('cy') ?? G_DEF.cy, half: q.has('zoom') ? 1060 / q.num('zoom') : G_DEF.half }) : cleanG(null);
  if (fixedG) Object.assign(G, G0);
  const save = () => {
    try { localStorage.setItem(PAIR_KEY, JSON.stringify(Object.assign({}, urlSet ? cleanSet(saved) : set, { G: fixedG ? cleanG(saved.G) : G }))); } catch (e) { /* 保存できなくても動作は続ける */ }
  };

  // ---- 今のサブ。on: サブが準備できて、2 体で映しているか
  const metrics = { main: { eyeY: (model.curves.eyeR.iris[1] + model.curves.eyeL.iris[1]) / 2, yMax: model.yMax }, sub: null };
  let name = '', frame = null, on = false, solo = null, seq = 0, timer = 0;
  const pairOf = () => (frame && frame.contentWindow && frame.contentWindow.__pair) || null;

  // 2 体の VIEW を計算し直して、伝える。メインの VIEW は、サブが見えるようになるまで動かさない
  function apply() {
    limitG(G, set, metrics);
    const p = pairOf();
    if (p && metrics.sub) { p.setView(viewOf(G, charPlace(set, 'sub'), metrics.sub.eyeY)); p.setOpts(set); p.setGeo(geoOf(set, metrics)); }
    if (on) { Object.assign(VIEW, viewOf(G, charPlace(set, 'main'), metrics.main.eyeY)); ST.drift = set.drift; }
    if (room) room.update();   // 左右・サブのキャラが変わったことを、相方の画面へ
    if (frame) frame.style.zIndex = set.front === 'sub' ? 3 : 1;   // 奥と手前は z-index だけで替える（DOM の中で動かすと、読み込み直される）
  }
  // ドラッグ・ホイール・「配置を戻す」の相手（ふだんの 1 体用と差し替える。js/render.js の place）
  const place = {
    v: G,
    limit: () => limitG(G, set, metrics),
    changed: apply,
    save,
    reset: () => { Object.assign(G, G0); apply(); save(); },
  };
  // ---- 離れた相方と動かす（ベータ。room.js）。欄を開いたときに、初めて読み込む（開かなければ、部屋のサーバーにもつながない）
  const roomBox = document.createElement('details'); roomBox.id = 'pairroom';
  roomBox.innerHTML = '<summary>離れた相方と動かす（ベータ）</summary><div></div>';
  let room = null;
  const roomSetting = () => { const p = pairOf(); return on && p && metrics.sub ? { t: 's', side: geoOf(set, metrics).side, exprs: p.face.exprs, cam: p.face.cam } : null; };
  roomBox.addEventListener('toggle', async () => {
    if (!roomBox.open || room) return;
    room = (await import('./room.js?v=' + JS_V)).createRoom({ root: roomBox.lastElementChild, buildSliders, setting: roomSetting, toSub: (m) => { const p = pairOf(); if (p && metrics.sub) p.setRemote(m); }, state: () => { const p = pairOf(); return p && metrics.sub ? p.remoteState() : null; } });
  });
  const panel = buildPairPanel({ $, buildSliders, CHOICES, RANGES }, set, {
    changed: () => { apply(); save(); },
    reset: () => { Object.assign(set, cleanSet(null)); Object.assign(G, G0); apply(); save(); },
  });

  $('#pairopts').appendChild(roomBox);
  try { if (sessionStorage.getItem('keshin2d.room')) roomBox.open = true; } catch (e) { /* 使えなくても、欄を開けばつながる */ }   // 部屋を開いたまま、このページを開き直したとき

  // 毎コマ: メインの様子を、サブへ伝える（サブが、見つめる・頷くのを決めるのに使う）。入れ物は 1 つを使い回す。
  // smile は、表情を足したあとの値（数字キーで笑ったときも分かる）
  const cue = { mouth: 0, vol: 0, mic: false, yaw: 0, smile: 0 };
  function tick() {
    const p = pairOf();
    if (!p) return;
    cue.mouth = F.mouthOpen; cue.vol = lipNow.vol; cue.mic = !!ST.micOn; cue.yaw = F.yaw; cue.smile = F.eyeSmile;
    p.setCue(cue);
  }

  // 配信用の URL で始めたときに隠してあるメインを出す（avatar.js のいちばん下）。2 つあとのコマで出す（2 体用の配置で描き直してから見せる）
  const showMain = () => { if (view.style.visibility) requestAnimationFrame(() => requestAnimationFrame(() => { view.style.visibility = ''; })); };
  function enter() {
    if (on) return;
    on = ST.pair = true; solo = Object.assign({}, VIEW);
    setPlace(place); setCrop(true); setTick(tick); document.body.classList.add('pair'); panel.show(true); showMain();
  }
  function leave() {
    if (!on) return;
    if (room) room.close();   // 欄ごと隠れるので、開けたまま忘れないように、部屋も閉じる
    on = ST.pair = false; ST.drift = 1; Object.assign(VIEW, solo); solo = null;   // 1 体用の配置へ戻す（ペアの間は、1 体用の保存に触っていない）
    setPlace(null); setCrop(false); setTick(null); document.body.classList.remove('pair'); panel.show(false);
  }
  // サブの窓を外す。先に、コマの更新を止めて WebGL を手放させる（iframe を外すだけだと、GPU のメモリがしばらく残ることがある）
  function drop() {
    clearInterval(timer); timer = 0;
    if (!frame) return;
    const p = pairOf();
    if (p) try { p.dispose(); } catch (e) { /* 後始末に失敗しても、外す */ }
    frame.remove(); frame = null; metrics.sub = null;
  }
  function fail(why) {
    const n = name;
    set_('');
    msg('サブのキャラ「' + n + '」を読み込めませんでした（' + why + '）。');
  }

  function set_(next) {
    const id = ++seq;   // 前の読み込みの結果と時間切れは、番号が古いので捨てる
    drop();
    name = next; $('#pairsel').value = next;
    if (!next) { leave(); showMain(); msg(''); return; }
    msg('サブのキャラを読み込み中…');
    const p = new URLSearchParams({ model: next, role: 'sub', ui: '0', bg: 'transparent' });
    if (q.has('hair')) p.set('hair', q.get('hair'));
    if (q.has('seed')) p.set('seed', String(q.num('seed') + 1));   // 同じ数だと、同じモデル同士で、まばたきまでそろう
    // URL で渡されたサブの調整（URL の pair= のキャラの分だけ。ほかのキャラを選び直したら、付けない）
    if (urlSet && next === PAIR_URL && urlSet.sub && typeof urlSet.sub === 'object' && Object.keys(urlSet.sub).length) p.set('set', JSON.stringify(urlSet.sub));
    const f = document.createElement('iframe');
    f.className = 'pairsub'; f.title = 'サブのキャラ'; f.tabIndex = -1; f.inert = true;
    f.style.visibility = 'hidden';   // 配置を伝えて、その配置で描き終わるまで見せない
    f.src = location.pathname + '?' + p.toString();
    view.before(f); frame = f;
    const t0 = performance.now();
    timer = setInterval(() => {
      if (id !== seq) return;
      const w = f.contentWindow;
      if (w && w.__loadError) { fail(w.__loadError); return; }
      if (w && w.__pair) {
        clearInterval(timer); timer = 0;
        metrics.sub = w.__pair.metrics;
        apply();
        w.__pair.whenDrawn(() => { if (id !== seq) return; enter(); apply(); if (room) room.update(true); f.style.visibility = ''; msg(''); });
      } else if (performance.now() - t0 > LOAD_LIMIT) fail(LOAD_LIMIT / 1000 + ' 秒待っても、準備が終わりません');
    }, 100);
  }
  const ready = () => on && !!metrics.sub && !!frame && frame.style.visibility === '';
  // 配信用の URL に入れる値: 2 体に共通の枠と、ペアの設定（初期値と違う物だけ）・サブの調整
  function urlParts() {
    if (!ready()) return null;
    const o = diffSet(set), sub = pairOf().getSet();
    if (Object.keys(sub).length) o.sub = sub;
    return { G: Object.assign({}, G), set: o };
  }
  return { get name() { return name; }, get ready() { return ready(); }, set: set_, urlParts };
}
