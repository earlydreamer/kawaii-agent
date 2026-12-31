// 離れた相方が、サブを自分のカメラで動かす「部屋」（ベータ）の、操作画面の側。操作パネルの「ペア」の中の欄を開いたときに、host.js が読み込む。
// 部屋のサーバーは tools/room.py（表示用のサーバー tools/serve.py の /ws）。ここは、ボタンと表示と、届いた動きをサブへ渡すことだけ。設計は docs/ONLINE_DESIGN.md。
// サーバーへ送る物: { t: 'do', do: 'open'|'close'|'allow'|'deny'|'kick' }・{ t: 's', … }（相方の画面に渡す設定。env.setting() が作る）
// サーバーから届く物: { t: 'room', state, url, pw, guest, err }・{ t: 'gf', v, n }（相方の動き）・{ t: 'ge', x }（相方の表情）
// env: { root（欄の中身を入れる所）, buildSliders（ui.js）, setting()（まだ 2 体で映していなければ null）, toSub(m)（サブの窓へ渡す）, state()（サブの窓の { live, wait }） }
const DELAY_KEY = 'keshin2d.room.delay.v1', FLAG = 'keshin2d.room';   // FLAG: 部屋を開いている印（ページを開き直したとき、自動でつなぎ直す。sessionStorage）

export function createRoom({ root, buildSliders, setting, toSub, state }) {
  root.innerHTML = `
    <div class="hint">相方が、自分のカメラでサブを動かします。相方に要るのは、カメラの付いたパソコンと Chrome だけです。届くのは、動きの数字と表情の名前だけで、映像・声・キャラの絵は送りません。</div>
    <div id="rmnote" class="hint">URL は、Cloudflare の試験用のしくみ（Quick Tunnel）で作ります。押すと、<a href="https://www.cloudflare.com/website-terms/" target="_blank" rel="noopener noreferrer">Cloudflare の利用条件</a>に同意したことになります。</div>
    <div id="rmstate" class="hint" role="status"></div>
    <div id="rmerr" class="hint bad" role="alert"></div>
    <div id="rmnofile" class="hint" role="alert" hidden><b class="bad">cloudflared が、まだありません。</b><br>Cloudflare の <a href="https://github.com/cloudflare/cloudflared/releases/latest" target="_blank" rel="noopener noreferrer">cloudflared</a> を、はじめに 1 回だけ用意します。
      Windows では <b>cloudflared-windows-amd64.exe</b> をダウンロードし、名前を <b>cloudflared.exe</b> に変えて、Keshin2D の <b>tools</b> フォルダに入れます。入れたら、もう一度「部屋を開く」を押してください（開き直さなくて大丈夫です）。</div>
    <div id="rmask" class="row" hidden><button data-do="allow" class="on">許可する</button><button data-do="deny">ことわる</button></div>
    <button id="rmopen" data-do="open" class="wide">部屋を開く</button>
    <div id="rmon" hidden>
      <button id="rmcopy" class="wide">招待をコピー</button><textarea id="rmtext" readonly hidden aria-label="招待の文"></textarea>
      <div id="rmdelay"></div>
      <div class="row"><button id="rmkick" data-do="kick">退出してもらう</button><button data-do="close">部屋を閉じる</button></div>
    </div>`;
  const $ = (s) => root.querySelector(s), title = document.title;
  let ws = null, opened = false, asked = false, info = { state: 'closed', guest: 'none', err: '' }, told = '';
  const send = (m) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); };

  // さらに遅らせる長さ（通話の声より、口の動きが先に出るとき）
  const set = { delay: 0 };
  try { set.delay = Math.min(Math.max(+localStorage.getItem(DELAY_KEY) || 0, 0), 500); } catch (e) { /* 保存が使えない環境では 0 */ }
  const tellDelay = () => toSub({ t: 'delay', ms: set.delay });
  const slider = { key: 'delay', label: '相方の動きを遅らせる', min: 0, max: 500, def: 0, step: 10, fmt: (v) => Math.round(v) + ' ミリ秒' };
  buildSliders($('#rmdelay'), [slider], set, () => { tellDelay(); try { localStorage.setItem(DELAY_KEY, String(set.delay)); } catch (e) { /* 保存できなくても動作は続ける */ } });
  slider.input.value = set.delay; slider.show();

  const text = () => `Keshin2D の部屋への招待です。\nURL: ${info.url}\nパスワード: ${info.pw}\nカメラの付いたパソコンの Chrome で開いてください。カメラの映像と声は送られません。`;
  function show() {
    const s = info.state, g = info.guest, on = s !== 'closed', st = state();
    $('#rmopen').hidden = $('#rmnote').hidden = on || !opened; $('#rmon').hidden = !on; $('#rmask').hidden = g !== 'wait'; $('#rmcopy').hidden = s !== 'open'; $('#rmkick').hidden = g !== 'in' && g !== 'away';
    if (s !== 'open') $('#rmtext').hidden = true;
    $('#rmnofile').hidden = info.err !== 'nofile'; $('#rmerr').textContent = info.err === 'nofile' ? '' : info.err;
    $('#rmstate').textContent = !opened ? 'この欄は、start.bat（tools/serve.py）で開いたときだけ使えます。'
      : s === 'opening' ? '○ URL を作っています…（10〜20 秒ほど）' : s === 'closed' ? ''
      : g === 'wait' ? '● 相方が入ろうとしています。知っている人なら「許可する」を押してください。'
      : g === 'away' ? '● 相方が離れました。戻るのを待っています。' : g !== 'in' ? '○ 相方を待っています。「招待をコピー」で、URL とパスワードを送ってください。'
      : st && st.live ? `● 相方が動かしています（待ち ${st.wait} ミリ秒）` : '● 相方とつながっています。まだ動きが届いていません。';
    document.title = g === 'wait' ? '● 相方が入室を待っています' : title;
    try { if (on) sessionStorage.setItem(FLAG, '1'); else if (opened) sessionStorage.removeItem(FLAG); } catch (e) { /* 使えなくても動作は続ける */ }
  }
  // 押した結果が、パネルの下に隠れないように、欄の全体（知らせがあれば、その文）が見える所まで動かす
  function reveal() {
    root.parentElement.scrollIntoView({ block: 'nearest' });
    for (const s of ['#rmerr', '#rmnofile']) if ($(s).textContent && !$(s).hidden) $(s).scrollIntoView({ block: 'nearest' });
  }
  // 相方の画面に渡す設定（サブの側・選べる表情・口の合わせ方）。変わったときだけ送る
  function update(force) {
    const m = setting(); if (!m) return;
    const s = JSON.stringify(m); if (s === told && !force) return;
    told = s; tellDelay();
    if (ws && ws.readyState === 1) ws.send(s);
  }

  for (const b of root.querySelectorAll('[data-do]')) b.addEventListener('click', () => { if (b.dataset.do === 'open') { asked = true; update(true); } send({ t: 'do', do: b.dataset.do }); });
  $('#rmcopy').addEventListener('click', async () => {
    let ok = true; try { await navigator.clipboard.writeText(text()); } catch (e) { ok = false; }
    $('#rmcopy').textContent = ok ? 'コピーしました' : '下の文字を選んで、コピーしてください';
    if (!ok) { $('#rmtext').value = text(); $('#rmtext').hidden = false; $('#rmtext').select(); }   // ふだんは、URL とパスワードを画面に出さない（配信に写らないように）
    setTimeout(() => { $('#rmcopy').textContent = '招待をコピー'; }, 2500);
  });

  function connect() {
    ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws');
    ws.onopen = () => { opened = true; update(true); };
    ws.onmessage = (e) => {
      let m; try { m = JSON.parse(e.data); } catch (err) { return; }
      if (m.t === 'gf' || m.t === 'ge') toSub(m); else if (m.t === 'room') { const was = info.state; info = m; show(); if (asked && (m.err || m.state !== was)) reveal(); }
    };
    ws.onclose = () => {
      const was = opened; info = { state: 'closed', guest: 'none', err: was ? 'サーバーが止まっています（start.bat を開き直してください）。' : '' }; opened = was; show();
      if (was) { $('#rmopen').hidden = $('#rmnote').hidden = true; setTimeout(connect, 2000); }
    };
  }
  show(); $('#rmstate').textContent = '';
  connect();
  setInterval(() => { if (info.guest === 'in') show(); }, 1000);
  return { update, close: () => { if (info.state !== 'closed') send({ t: 'do', do: 'close' }); } };   // update(true): 中身が同じでも送り直す（サブを読み込み直したとき。相方の画面が、表情を送り直す）
}
