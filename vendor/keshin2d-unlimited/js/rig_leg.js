// 脚の屈伸（model.legIK）。avatar.js から分けた（Unlimited のリファクタリングの段階 1。中身は変えていない）。
// 股関節は体と一緒に動き（腰のゆれ・上下）、足首から下（靴）は床に止めたまま。体が沈むと、ひざが下がって少し外へ逃げ、太もも・ひざ下が縮む。
// 太ももの下の端と、ひざ下のひざの位置は、同じ点（ひざ）を通るので、関節がずれない。座標はモデルの座標
//   {"L": {"thigh": 名前, "shin": 名前, "hip": [x, y], "knee": [x, y], "ankle": [x, y], "bendDir": -1}, "R": {...}, "outK": 0.45, "kneeSquash": 0.55}
// env: model・clamp・lerp・bodyT（体の動き）と、そのときの frameT・body（getter）
export function setupLegIK(env) {
  const { model, clamp, lerp, bodyT } = env;
  const LEG_IK = model.legIK && typeof model.legIK === 'object' ? model.legIK : null, LEG_PART = {};
  const BY_IN_BODYT = !!(model.bodyY && typeof model.bodyY === 'object' && model.bodyY.noFade);   // model.bodyY.noFade: 体の上下は、bodyT が、もう足している
  if (LEG_IK) for (const sd of ['L', 'R']) {
    const g = LEG_IK[sd];
    if (g && g.thigh && g.shin && g.hip && g.knee && g.ankle) { const st = { g, stamp: -1, dH: [0, 0], dK: [0, 0] }; LEG_PART[g.thigh] = { st, kind: 'thigh' }; LEG_PART[g.shin] = { st, kind: 'shin' }; }
  }
  function legUpdate(st) {
    if (st.stamp === env.frameT) return;
    st.stamp = env.frameT;
    const g = st.g, o = [0, 0];
    bodyT(g.hip[0], g.hip[1], o);                                   // 腰のゆれ（body.hip）は、ここで受け取る
    const dHx = o[0] - g.hip[0], dHy = o[1] - g.hip[1] + (BY_IN_BODYT ? 0 : env.body.by);   // 上下（body.by）は、股関節にそのまま（二重に足さない）
    const kr = (g.ankle[1] - g.knee[1]) / Math.max(1, g.ankle[1] - g.hip[1]);
    const dip = Math.max(0, dHy), sq = typeof LEG_IK.kneeSquash === 'number' ? LEG_IK.kneeSquash : 0.55, outK = typeof LEG_IK.outK === 'number' ? LEG_IK.outK : 0.45;
    st.dH[0] = dHx; st.dH[1] = dHy;
    st.dK[0] = dHx * kr + (g.bendDir || 0) * Math.sqrt(dip) * outK * 2.2; st.dK[1] = dHy * (1 - sq);
  }
  function legPart(L, info) {
    const st = info.st, g = st.g;
    return { cell: 24, deform: (x, y, out) => {
      legUpdate(st);
      let w0, w1;
      if (info.kind === 'thigh') {
        const t = clamp((y - g.hip[1]) / (g.knee[1] - g.hip[1]), 0, 1);
        out[0] = x + lerp(st.dH[0], st.dK[0], t); out[1] = y + lerp(st.dH[1], st.dK[1], t);
      } else {
        const sN = clamp((g.ankle[1] - y) / (g.ankle[1] - g.knee[1]), 0, 1), w = sN * sN * (3 - 2 * sN);   // 足首（0）から、ひざ（1）へ。足首から下は動かさない
        out[0] = x + st.dK[0] * w; out[1] = y + st.dK[1] * w;
      }
    } };
  }
  return { LEG_PART, legPart };
}
