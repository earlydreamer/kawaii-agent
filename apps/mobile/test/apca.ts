// DESIGN.md의 대비 표와 같은 기준(apca-w3 0.1.9, 0.98G-4g 상수)을 의존성 없이 계산한다.

type Rgb = [number, number, number];

function parseColor(color: string): { rgb: Rgb; alpha: number } {
  if (/^#[0-9a-f]{6}$/i.test(color)) return { rgb: [1, 3, 5].map(index => parseInt(color.slice(index, index + 2), 16)) as Rgb, alpha: 1 };
  const match = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(color);
  if (!match) throw new Error(`Unsupported color: ${color}`);
  return { rgb: [Number(match[1]), Number(match[2]), Number(match[3])], alpha: Number(match[4]) };
}

export const channels = (color: string): Rgb => parseColor(color).rgb;
export const alphaOf = (color: string): number => parseColor(color).alpha;

/** 불투명한 바닥색부터 차례로 겹친 결과 색. */
export function alphaComposite(...layers: string[]): Rgb {
  const [base, ...rest] = layers.map(parseColor);
  if (base.alpha !== 1) throw new Error('The bottom layer must be opaque');
  return rest.reduce<Rgb>((under, { rgb, alpha }) => rgb.map((value, index) => value * alpha + under[index] * (1 - alpha)) as Rgb, base.rgb);
}

function screenLuminance(rgb: Rgb): number {
  const y = [0.2126729, 0.7151522, 0.072175].reduce((sum, weight, index) => sum + weight * (Math.round(rgb[index]) / 255) ** 2.4, 0);
  return y > 0.022 ? y : y + (0.022 - y) ** 1.414;
}

/** 배경 레이어 위 글자의 |Lc|. */
export function apcaLc(text: string, ...background: string[]): number {
  const textY = screenLuminance(channels(text));
  const backgroundY = screenLuminance(alphaComposite(...background));
  const contrast = backgroundY > textY
    ? (backgroundY ** 0.56 - textY ** 0.57) * 1.14
    : (textY ** 0.62 - backgroundY ** 0.65) * 1.14;
  return contrast < 0.1 ? 0 : (contrast - 0.027) * 100;
}
