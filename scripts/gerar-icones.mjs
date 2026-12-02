// Gera os ícones PNG do app (public/icone-192.png, icone-512.png e
// apple-touch-icon.png) a partir do mesmo desenho de public/favicon.svg,
// sem dependências: rasteriza retângulos arredondados com supersampling.
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const FUNDO = [15, 118, 110];
const BRANCO = [255, 255, 255];
const CLARO = [153, 213, 205];
// Mesmas formas do SVG (viewBox 64x64)
const FORMAS = [
  { x: 12, y: 16, w: 12, h: 32, r: 3, cor: BRANCO },
  { x: 26, y: 24, w: 12, h: 24, r: 3, cor: CLARO },
  { x: 40, y: 12, w: 12, h: 36, r: 3, cor: BRANCO },
];

function dentro(px, py, f) {
  if (px < f.x || py < f.y || px > f.x + f.w || py > f.y + f.h) return false;
  const cx = Math.min(Math.max(px, f.x + f.r), f.x + f.w - f.r);
  const cy = Math.min(Math.max(py, f.y + f.r), f.y + f.h - f.r);
  return (px - cx) ** 2 + (py - cy) ** 2 <= f.r * f.r;
}

/** cantos: raio do fundo (0 = quadrado cheio, para o ícone "maskable" e o do iPhone). */
function desenhar(tam, cantos) {
  const S = 4;
  const px = Buffer.alloc(tam * tam * 4);
  const fundo = { x: 0, y: 0, w: 64, h: 64, r: cantos };
  for (let y = 0; y < tam; y++)
    for (let x = 0; x < tam; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < S; sy++)
        for (let sx = 0; sx < S; sx++) {
          const u = ((x + (sx + 0.5) / S) / tam) * 64;
          const v = ((y + (sy + 0.5) / S) / tam) * 64;
          if (!dentro(u, v, fundo)) continue;
          const f = FORMAS.find((f) => dentro(u, v, f));
          const c = f ? f.cor : FUNDO;
          r += c[0]; g += c[1]; b += c[2]; a += 255;
        }
      const n = S * S;
      const i = (y * tam + x) * 4;
      const cob = a / n / 255;
      px[i] = cob ? Math.round(r / n / cob) : 0;
      px[i + 1] = cob ? Math.round(g / n / cob) : 0;
      px[i + 2] = cob ? Math.round(b / n / cob) : 0;
      px[i + 3] = Math.round(a / n);
    }
  return px;
}

const TABELA = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function crc(buf) {
  let c = -1;
  for (const b of buf) c = TABELA[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function bloco(tipo, dados) {
  const t = Buffer.from(tipo);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(dados.length);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc(Buffer.concat([t, dados])));
  return Buffer.concat([len, t, dados, c]);
}
function png(tam, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(tam, 0);
  ihdr.writeUInt32BE(tam, 4);
  ihdr[8] = 8; // bits
  ihdr[9] = 6; // RGBA
  const linhas = Buffer.alloc(tam * (tam * 4 + 1));
  for (let y = 0; y < tam; y++) rgba.copy(linhas, y * (tam * 4 + 1) + 1, y * tam * 4, (y + 1) * tam * 4);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    bloco('IHDR', ihdr),
    bloco('IDAT', deflateSync(linhas, { level: 9 })),
    bloco('IEND', Buffer.alloc(0)),
  ]);
}

writeFileSync('public/icone-192.png', png(192, desenhar(192, 14)));
writeFileSync('public/icone-512.png', png(512, desenhar(512, 0)));
writeFileSync('public/apple-touch-icon.png', png(180, desenhar(180, 0)));
console.log('ícones gerados em public/');
