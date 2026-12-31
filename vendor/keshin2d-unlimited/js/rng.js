// 乱数（まばたきの間と形・視線のゆれ・髪の揺れの始まりの位相・デモ）を、ここ 1 か所から取る。
// URL に seed=数 があると、決まった並びになる（撮影・回帰テストで、デモの絵も毎回同じにするため。partsgen/tools/regress.py が seed=1 を付ける）。
// 無ければ Math.random（前と同じ）。
// 決まった並びは mulberry32（32 ビットの小さい擬似乱数。見た目のゆらぎに使うだけなので、質はこれで足りる）
export function setupRng(q) {
  const v = q && q.get('seed');
  if (v === null || v === undefined || v === '' || !isFinite(+v)) return { random: () => Math.random(), seeded: false };
  let s = (Math.floor(+v) >>> 0) || 1;
  const random = () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { random, seeded: true };
}
