/**
 * Fotos de exemplo da demo: ilustrações SVG geradas no código (sem direitos
 * de imagem). O caminho diz o tipo de peça: "demo/<tipo>/<codigo>.svg".
 */
const FUNDOS = ['#e8f1ef', '#eef0f7', '#f4efe6', '#f1ecf4', '#e9eef2', '#f3f1ea'];
const cache = new Map<string, string>();

function hash(t: string): number {
  let h = 2166136261;
  for (let k = 0; k < t.length; k++) h = Math.imul(h ^ t.charCodeAt(k), 16777619);
  return h >>> 0;
}

function metal(dourado: boolean) {
  return dourado
    ? '<linearGradient id="m" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f3d98b"/><stop offset=".5" stop-color="#c9a24a"/><stop offset="1" stop-color="#8f6d24"/></linearGradient>'
    : '<linearGradient id="m" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f4f6f8"/><stop offset=".5" stop-color="#b8c0c8"/><stop offset="1" stop-color="#7d8790"/></linearGradient>';
}

const PEDRA = '#7fb7d6';

function desenho(tipo: string, h: number): string {
  const v = h % 3;
  switch (tipo) {
    case 'brinco':
      return v === 0
        ? '<circle cx="300" cy="420" r="110" fill="none" stroke="url(#m)" stroke-width="26"/><circle cx="500" cy="420" r="110" fill="none" stroke="url(#m)" stroke-width="26"/>'
        : `<circle cx="300" cy="300" r="22" fill="url(#m)"/><path d="M300 330 C250 420 250 500 300 540 C350 500 350 420 300 330Z" fill="${v === 1 ? PEDRA : 'url(#m)'}" stroke="url(#m)" stroke-width="10"/><circle cx="500" cy="300" r="22" fill="url(#m)"/><path d="M500 330 C450 420 450 500 500 540 C550 500 550 420 500 330Z" fill="${v === 1 ? PEDRA : 'url(#m)'}" stroke="url(#m)" stroke-width="10"/>`;
    case 'colar':
      return `<path d="M180 220 C220 520 580 520 620 220" fill="none" stroke="url(#m)" stroke-width="12" stroke-dasharray="${v === 0 ? '0' : '18 8'}"/>${
        v === 2
          ? '<path d="M400 470 l40 -40 a28 28 0 0 0 -40 -40 a28 28 0 0 0 -40 40z" fill="url(#m)"/>'
          : `<circle cx="400" cy="478" r="${v === 0 ? 26 : 34}" fill="${v === 0 ? PEDRA : 'url(#m)'}" stroke="url(#m)" stroke-width="8"/>`
      }`;
    case 'pulseira':
      return v === 1
        ? '<ellipse cx="400" cy="420" rx="230" ry="120" fill="none" stroke="url(#m)" stroke-width="34"/>'
        : `<ellipse cx="400" cy="420" rx="230" ry="120" fill="none" stroke="url(#m)" stroke-width="12" stroke-dasharray="26 10"/>${
            v === 2 ? '<circle cx="400" cy="548" r="26" fill="url(#m)"/><circle cx="300" cy="530" r="18" fill="' + PEDRA + '"/>' : ''
          }`;
    case 'anel':
      return `<circle cx="400" cy="460" r="140" fill="none" stroke="url(#m)" stroke-width="${v === 1 ? 40 : 26}"/>${
        v === 1 ? '' : `<path d="M400 250 l50 60 -50 60 -50 -60z" fill="${PEDRA}" stroke="url(#m)" stroke-width="10"/>`
      }`;
    case 'tornozeleira':
      return `<path d="M150 360 C260 520 540 520 650 360" fill="none" stroke="url(#m)" stroke-width="8" stroke-dasharray="14 8"/>${[230, 330, 470, 570]
        .map((x, k) => `<circle cx="${x}" cy="${k % 3 === 0 ? 430 : 470}" r="${12 + (h % 3) * 3}" fill="url(#m)"/>`)
        .join('')}`;
    default: // conjunto
      return '<path d="M200 200 C230 440 570 440 600 200" fill="none" stroke="url(#m)" stroke-width="10"/><circle cx="400" cy="400" r="28" fill="' + PEDRA + '" stroke="url(#m)" stroke-width="8"/><circle cx="300" cy="560" r="22" fill="url(#m)"/><circle cx="500" cy="560" r="22" fill="url(#m)"/>';
  }
}

export function svgDaFoto(caminho: string): string {
  const pronto = cache.get(caminho);
  if (pronto) return pronto;
  const h = hash(caminho);
  const tipo = caminho.split('/')[1] ?? 'conjunto';
  const dourado = !caminho.includes('-p.');
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="800" viewBox="0 0 800 800"><defs>${metal(dourado)}</defs>` +
    `<rect width="800" height="800" fill="${FUNDOS[h % FUNDOS.length]}"/>` +
    `<ellipse cx="400" cy="690" rx="250" ry="26" fill="#000" opacity=".05"/>${desenho(tipo, h)}</svg>`;
  const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  cache.set(caminho, url);
  return url;
}
