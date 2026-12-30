// 離れた相方の動き（ベータ）: 届いた数字をためて、なめらかにつなぐ。通信にも画面にも触らない計算だけ（partsgen/tools/pair_check.mjs が確かめる）。
// 使う所: サブの窓（js/input/partner.js）と、相方の画面（tools/room_web/guest.js。KEYS だけ）。設計は docs/ONLINE_DESIGN.md。
// 届くのは 1 秒に 30 回ほど。届く間はばらつく（Wi-Fi では、まとまって届くこともある）ので、遅れて届く分だけ待ってから動かす。待つ長さは、届き方を見て自動で決める。

// 送る数字の並び（カメラが決める値。名前は js/presets.js の PARAMS）。変えたら、tools/room.py の COUNT も合わせる
export const KEYS = ['yaw', 'pitch', 'roll', 'bodyX', 'eyeR', 'eyeL', 'eyeSmile', 'gazeX', 'gazeY', 'browY', 'browAngle', 'mouthOpen', 'mouthForm', 'mouthWidth'];

// ---- 調整する所（ミリ秒）
export const STEP = 35;      // コマの間（1 秒に 30 回）
export const WAIT = 300;     // 待つ長さの上限
export const LOST = 1500;    // これだけ届かなければ、とだえたとみなして、自動の動きへ戻す
export const FADE = 800;     // 自動の動きと、相方の動きの、入れ替わりにかける時間
const MOST = 240, SEEN = 150;   // ためておくコマの数・届き方を見るコマの数

const clamp = (v, a, b) => Math.min(Math.max(v, a), b);

// range: 値の名前 → { min, max, def }。時刻 t は、呼ぶ側が渡す（ミリ秒。どの時計でもよい）
export function createRemote(range) {
  const buf = [], late = [], now = {};   // late: いちばん早く届いたコマより、どれだけ遅れて届いたか、now: いまの値
  for (const k of KEYS) now[k] = range[k].def;
  let off = null, at = -1e9, wait = 60, goal = 60, u = 0;   // off: 相方の時計とのずれ（いちばん早く届いたコマで測る）、at: 最後に届いた時刻、wait・goal: 待つ長さと、その行き先、u: 入れ替わりの進み 0〜1
  const self = {
    now,
    delay: 0,   // さらに遅らせる（ミリ秒。通話の声に合わせるとき）
    get wait() { return Math.round(wait + self.delay); },
    live: (t) => t - at < LOST,
    // v: 値の並び（KEYS の順）、n: 相方の時計での時刻、t: 届いた時刻。形のおかしい物・順番の古い物は、使わない
    push(v, n, t) {
      if (!Array.isArray(v) || v.length !== KEYS.length || !v.every(Number.isFinite) || !Number.isFinite(n)) return false;
      const d = t - n, last = buf[buf.length - 1];
      if (off === null || (Math.abs(d - off) > 5000 && !self.live(t)) || (last && n < last.n - 5000)) { buf.length = late.length = 0; off = d; }   // はじめて・開き直した
      else if (last && n <= last.n) return false;
      off = d < off ? d : off + (d - off) * 0.002;   // 2 台の時計の進み方の違いに、ゆっくり合わせる
      late.push(d - off); if (late.length > SEEN) late.shift();
      goal = Math.min(WAIT, STEP + [...late].sort((a, b) => a - b)[Math.floor(late.length * 0.95)]);   // 20 コマに 1 つくらいの、特に遅いコマは待たない
      at = t;
      buf.push({ n, v: v.map((x, i) => clamp(x, range[KEYS[i]].min, range[KEYS[i]].max)) });
      if (buf.length > MOST) buf.shift();
      return true;
    },
    // 毎コマ呼ぶ。now を進めて、相方の動きを混ぜる割合（0 = 自動の動きだけ 〜 1 = 相方の動きだけ）を返す
    step(dt, t) {
      wait += clamp(goal - wait, -100 * dt, 300 * dt);   // 待つ長さを変えるときも、飛ばずに、少しゆっくり（速く）動かして合わせる
      if (buf.length) {
        const s = t - off - wait - self.delay;
        while (buf.length > 1 && buf[1].n <= s) buf.shift();
        const [a, b] = buf, f = b ? clamp((s - a.n) / (b.n - a.n), 0, 1) : 0;
        KEYS.forEach((k, i) => { now[k] = b ? a.v[i] + (b.v[i] - a.v[i]) * f : a.v[i]; });
      }
      u = clamp(u + (self.live(t) ? 1 : -1) * dt * 1000 / FADE, 0, 1);
      return u * u * u * (u * (6 * u - 15) + 10);   // 始まりと終わりが、なめらか
    },
  };
  return self;
}
