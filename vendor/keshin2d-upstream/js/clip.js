// 演技「ひょこっ＋動画」（実験 50）の 動画: clips/<モデルの名前>/clips.json（無ければ、何もしない = 前と同じ）。
//   動画は 最初に 丸ごと 読み込む（ビューアの サーバーは 部分だけ 配れないので、止めて 見る コマへ 確実に 飛べるように）。
//   キャラの 層の あと・手の 前に、1 枚の 板として 描く（js/avatar.js）。置く所は モデルの 画素（x・y = まん中、h = 高さ。幅は 動画の 縦横の 比）。
//   key = 'green' なら、緑一色の 背景を 抜く（js/avatar.js の シェーダーの uKey）。'alpha' は 背景が 透明な 動画（WebM の 透過）。
// 使い方（js/avatar.js）:
//   const C = await setupClip({ dir, q, gl, makeMesh, uploadPos, draw, def });   // def = { x, y, h }（clips.json に 無いときの 置き場所）
//   C.ok（読み込みの Promise）・C.ready()・C.dur()（長さが 分からない 動画は 0）・C.known()・C.play()・C.stop()・C.ended()・C.still(秒)・C.showing()・C.draw(濃さ)
//   C.pos = { x, y, h, vol }（今の 置き場所と 音の 大きさ。パネルが 書き換える）・C.base（clips.json の 値）・C.url（URL で 決めた 項目）・C.file・C.key
// URL: clip=0（動画なし）・clip_file=<名前>（同じ フォルダの 別の 動画）・clip_key=green|alpha・clip_x=・clip_y=・clip_h=・clip_vol=・clip_end=<秒>
// clips.json の end = その秒で 止めて「終わった」と 見る（動画の 終わりに 崩れた コマが ある とき。書かなければ 最後まで。実験 50d）
export async function setupClip(env) {
  const { dir, q, gl, makeMesh, uploadPos, draw, def } = env;
  let cfg = null;
  try { const r = await fetch(dir + '/clips.json'); if (r.ok) cfg = await r.json(); } catch (e) { cfg = null; }
  const c0 = cfg && cfg.hyokov;
  if (!c0 || !c0.file) return null;
  const num = (v, d) => (v !== undefined && v !== null && v !== '' && Number.isFinite(+v) ? +v : d);
  const file = q.get('clip_file') ? String(q.get('clip_file')).replace(/[^A-Za-z0-9_.\-]/g, '') : String(c0.file);
  const key = (q.get('clip_key') || c0.key || 'alpha') === 'green' ? 'green' : 'alpha';
  const base = { x: num(c0.x, def.x), y: num(c0.y, def.y), h: num(c0.h, def.h), vol: Math.min(Math.max(num(c0.vol, 1), 0), 1) };
  const url = {}, pos = {};
  for (const k of ['x', 'y', 'h', 'vol']) { url[k] = q.has('clip_' + k) && Number.isFinite(+q.get('clip_' + k)); pos[k] = url[k] ? +q.get('clip_' + k) : base[k]; }
  pos.vol = Math.min(Math.max(pos.vol, 0), 1);
  const end = Math.max(q.has('clip_end') && Number.isFinite(+q.get('clip_end')) ? +q.get('clip_end') : num(c0.end, 0), 0);   // 0 = 最後まで

  const video = document.createElement('video');
  video.playsInline = true; video.preload = 'auto'; video.loop = false;
  let ok = false, playing = false, showing = false, endedFlag = false, dirty = true;
  video.addEventListener('ended', () => { endedFlag = true; playing = false; });
  let blobUrl = '';
  const loaded = (async () => {
    const r = await fetch(dir + '/' + encodeURIComponent(file));
    if (!r.ok) throw new Error('動画を 読めません: ' + file + '（' + r.status + '）');
    video.src = blobUrl = URL.createObjectURL(await r.blob());
    await new Promise((res, rej) => {
      video.addEventListener('loadeddata', res, { once: true });
      video.addEventListener('error', () => rej(new Error('動画を 再生できません: ' + file)), { once: true });
    });
    ok = true;
    if (!Number.isFinite(video.duration)) console.log('動画の 長さが 分かりません（' + file + '）。終わったのを 見て 飛び出します（見るコマは 30 秒まで）');
  })();
  loaded.catch(() => { if (blobUrl) { URL.revokeObjectURL(blobUrl); blobUrl = ''; } });
  loaded.catch((e) => console.warn(e.message));   // 読めなくても 止めない（演技の ボタンが 薄いまま = 出せない）

  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const mesh = makeMesh(new Float32Array(8), new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), new Uint16Array([0, 1, 2, 0, 2, 3]));

  const rawDur = () => (ok && Number.isFinite(video.duration) ? video.duration : 0);   // 長さが 分からない（WebM の 録画に 多い Infinity）ときは 0
  const dur = () => (end > 0 ? (rawDur() > 0 ? Math.min(rawDur(), end) : (ok ? end : 0)) : rawDur());   // 止める 秒（end）が あれば、そこまで
  let gen = 0, hasFrame = false;   // gen: play・stop・still の 呼ばれた 順の 番号（古い 再生の 失敗が、あとの 止めた絵に 効かないように。コードの 見直し）。hasFrame: 送った コマが ある
  const setVol = () => { video.volume = Math.min(Math.max(pos.vol, 0), 1); };
  function play() {   // 頭から 流す。音つきで 流せない（ページを 開いてから 一度も 操作していない など）ときは、音を 消して 流す
    if (!ok) return false;
    const g = ++gen;
    endedFlag = false; showing = true; playing = true; dirty = true; hasFrame = false;   // 前の コマ（止めた絵）を 出さない
    video.pause(); video.currentTime = 0; setVol(); video.muted = pos.vol <= 0;
    const p = video.play();
    if (p && p.catch) p.catch(() => {
      if (g !== gen || !showing) return;
      video.muted = true;
      console.log('動画の 音を 流せないので、音を 消して 流します（ブラウザの 決まり。ページを 1 回 クリックすると 音も 出ます）');
      return video.play().catch((e) => { if (g !== gen) return; console.log('動画を 流せませんでした:', e && e.message); endedFlag = true; playing = false; });
    });
    return true;
  }
  function stop() { gen++; video.pause(); playing = false; showing = false; }
  function ended() { return endedFlag || (ok && !playing && showing) || (playing && end > 0 && video.currentTime >= end); }   // 止める 秒に 来たら 終わり
  function still(t) {   // その秒の コマで 止めて 見せる（位置合わせ・止めた絵）
    if (!ok) return Promise.resolve(false);
    gen++;
    video.pause(); playing = false; showing = true; endedFlag = false;
    const tt = Math.min(Math.max(+t || 0, 0), dur() > 0 ? Math.max(dur() - 0.02, 0) : 30);
    if (Math.abs(video.currentTime - tt) < 1e-3) { dirty = true; return Promise.resolve(true); }
    return new Promise((res) => {
      const done = (v) => { clearTimeout(tm); dirty = true; res(v); };
      const tm = setTimeout(() => done(false), 3000);
      video.addEventListener('seeked', () => done(true), { once: true });
      video.currentTime = tt;
    });
  }
  function drawClip(alpha) {
    if (!ok || !showing) return;
    const fresh = video.readyState >= 2 && !video.seeking;
    if (!fresh && !hasFrame) return;
    const vw = video.videoWidth || 1, vh = video.videoHeight || 1, h = pos.h, w = h * vw / vh, x0 = pos.x - w / 2, y0 = pos.y - h / 2;
    const p = mesh.pos;
    p[0] = x0; p[1] = y0; p[2] = x0 + w; p[3] = y0; p[4] = x0 + w; p[5] = y0 + h; p[6] = x0; p[7] = y0 + h;
    uploadPos(mesh);
    if (fresh && (playing || dirty)) {   // 流している間は 毎コマ、止めている間は 替わった時だけ 絵を 送る
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
      dirty = false; hasFrame = true;
    }
    draw(mesh, tex, alpha, key === 'green');
  }
  return { ok: loaded, ready: () => ok, dur, known: () => dur() > 0, play, stop, ended, still, showing: () => showing, draw: drawClip, setVol,
    pos, base, url, file, key, end, video };
}
