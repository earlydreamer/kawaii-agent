// 口の位置（口の動きの基準になる、口のまん中の「組」）。avatar.js から分けた（Unlimited のリファクタリングの段階 1）。
// 口の形は、キーの形（model.json の keyMouth。js/keyshape.js）で描く。ここは、口を顔と一緒に動かす組（group）だけを作る。
// 式で描く口（mouthVector・口の形 2）・口のコマの絵・線の絵で描く口（前の作り方）は、段階 4 で外した
// env: avatar.js の値と関数（FIT_Z・MOUTH_LEAD_FIT・MOUTH_ROUND・R0・makeGroup・model）
export function setupMouth(env) {
  const { FIT_Z, MOUTH_LEAD_FIT, MOUTH_ROUND, R0, makeGroup, model } = env;
  const c = model.curves.mouth, n = c.Y.length;
  const cx = (c.xa + c.xb) / 2, hw0 = (c.xb - c.xa) / 2, yc0 = (c.Y[0] + c.Y[n - 1]) / 2;
  const group = makeGroup(cx, yc0, 0.92 * R0, 0, 0, { lead: 0.2, leadFit: MOUTH_LEAD_FIT, asym: 1.0, aw: hw0 * 0.5, fit: [FIT_Z, FIT_Z], round: MOUTH_ROUND, mouthPitch: hw0 });
  return { mouth: { group } };
}
