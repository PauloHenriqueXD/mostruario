/**
 * Catálogos: dados das peças e o PDF gerado no próprio aparelho.
 *
 * Três modos: tudo em estoque, novidades (marcação manual da peça) e peças
 * escolhidas à mão. Coleção é um filtro opcional. Só entram peças ativas e
 * com estoque. Dois layouts:
 *   - "grade": 6 peças por página, com código, nome e preço
 *   - "destaque": uma peça por página, foto grande e preço De/Por
 */
import { jsPDF } from 'jspdf';
import { formatarMoeda } from './formato';
import { db, type ConfigLocal } from './local';
import { supabase, urlFoto } from './supabase';
import { linkWhatsApp } from './venda';

export type ModoCatalogo = 'estoque' | 'novidades' | 'selecao';
export type LayoutCatalogo = 'grade' | 'destaque';

/** Peça como aparece no catálogo (sem custo, fornecedor nem estoque exato). */
export interface PecaCatalogo {
  id?: string;
  codigo: string;
  descricao: string;
  categoria: string | null;
  preco: number | null;
  preco_promocional: number | null;
  foto: string | null; // caminho da foto grande no bucket
  foto_mini: string | null;
}

/** Condições de pagamento (Ajustes): uma por linha. */
export function separarCondicoes(texto: string | null | undefined): string[] {
  return (texto ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
}

/** Descrições importadas às vezes vêm em MAIÚSCULAS: no catálogo ficam "Colar ondas cravejadas". */
export function textoBonito(t: string): string {
  const limpo = t.trim().replace(/\s+/g, ' ');
  if (limpo !== limpo.toUpperCase()) return limpo;
  const m = limpo.toLocaleLowerCase('pt-BR');
  return m.charAt(0).toLocaleUpperCase('pt-BR') + m.slice(1);
}

export const TITULOS: Record<ModoCatalogo, string> = {
  estoque: 'Catálogo',
  novidades: 'Novidades',
  selecao: 'Seleção especial',
};

// ---------------------------------------------------------------------
// Dados (app interno, com login)
// ---------------------------------------------------------------------
interface PecaServidor {
  id: string;
  codigo: string;
  descricao: string;
  preco: number;
  preco_promocional: number | null;
  novidade: boolean;
  data_entrada: string;
  categoria: { nome: string } | null;
  fotos_peca: { caminho: string; caminho_mini: string; principal: boolean; ordem: number }[];
  peca_colecao: { colecao_id: string }[];
}

export interface FiltroCatalogo {
  modo: ModoCatalogo;
  colecaoId: string | null;
  selecionadas: string[]; // ids, na ordem escolhida
}

/**
 * Peças ativas e com estoque, conforme o modo. Com internet consulta o
 * servidor (fotos grandes e coleções); sem internet usa as peças do aparelho.
 */
export async function carregarPecasCatalogo(f: FiltroCatalogo): Promise<PecaCatalogo[]> {
  if (navigator.onLine) {
    try {
      return await carregarDoServidor(f);
    } catch (e) {
      console.warn('Catálogo: usando as peças do aparelho.', e);
    }
  }
  return carregarDoAparelho(f);
}

async function carregarDoServidor(f: FiltroCatalogo): Promise<PecaCatalogo[]> {
  const linhas: PecaServidor[] = [];
  for (let de = 0; ; de += 1000) {
    let q = supabase
      .from('pecas')
      .select(
        'id, codigo, descricao, preco, preco_promocional, novidade, data_entrada, categoria:categorias(nome), fotos_peca(caminho, caminho_mini, principal, ordem), peca_colecao(colecao_id)',
      )
      .eq('ativo', true)
      .gt('estoque', 0)
      .order('codigo')
      .range(de, de + 999);
    if (f.modo === 'novidades') q = q.eq('novidade', true);
    if (f.modo === 'selecao') q = q.in('id', f.selecionadas.length ? f.selecionadas : ['00000000-0000-0000-0000-000000000000']);
    const { data, error } = await q;
    if (error) throw error;
    linhas.push(...((data ?? []) as unknown as PecaServidor[]));
    if (!data || data.length < 1000) break;
  }
  let lista = linhas.filter((p) => !f.colecaoId || p.peca_colecao.some((c) => c.colecao_id === f.colecaoId));
  if (f.modo === 'novidades') lista = lista.sort((a, b) => b.data_entrada.localeCompare(a.data_entrada) || a.codigo.localeCompare(b.codigo));
  if (f.modo === 'selecao') lista = ordenarPelaSelecao(lista, f.selecionadas);
  return lista.map((p) => {
    const foto = [...p.fotos_peca].sort((a, b) => Number(b.principal) - Number(a.principal) || a.ordem - b.ordem)[0];
    return {
      id: p.id,
      codigo: p.codigo,
      descricao: p.descricao,
      categoria: p.categoria?.nome ?? null,
      preco: Number(p.preco),
      preco_promocional: p.preco_promocional == null ? null : Number(p.preco_promocional),
      foto: foto?.caminho ?? null,
      foto_mini: foto?.caminho_mini ?? null,
    };
  });
}

async function carregarDoAparelho(f: FiltroCatalogo): Promise<PecaCatalogo[]> {
  let lista = await db.pecas.filter((p) => p.estoque > 0).toArray();
  if (f.modo === 'novidades')
    lista = lista.filter((p) => p.novidade).sort((a, b) => (b.data_entrada ?? '').localeCompare(a.data_entrada ?? ''));
  else lista = lista.sort((a, b) => a.codigo.localeCompare(b.codigo));
  if (f.modo === 'selecao') lista = ordenarPelaSelecao(lista.filter((p) => f.selecionadas.includes(p.id)), f.selecionadas);
  return lista.map((p) => ({
    id: p.id,
    codigo: p.codigo,
    descricao: p.descricao,
    categoria: p.categoria,
    preco: p.preco,
    preco_promocional: p.preco_promocional,
    foto: null,
    foto_mini: p.foto_mini,
  }));
}

function ordenarPelaSelecao<T extends { id: string }>(lista: T[], ordem: string[]): T[] {
  const pos = new Map(ordem.map((id, k) => [id, k]));
  return [...lista].sort((a, b) => (pos.get(a.id) ?? 0) - (pos.get(b.id) ?? 0));
}

// ---------------------------------------------------------------------
// Link online
// ---------------------------------------------------------------------
export function urlCatalogo(slug: string): string {
  return `${window.location.origin}${import.meta.env.BASE_URL}c/${slug}`;
}

function slugAleatorio(): string {
  const letras = 'abcdefghjkmnpqrstuvwxyz23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes, (b) => letras[b % letras.length]).join('');
}

/**
 * Endereço público para o catálogo. "Tudo" e "Novidades" com preço e sem
 * coleção usam links fixos; o resto cria um link novo (precisa de internet).
 */
export async function criarLinkCatalogo(f: FiltroCatalogo, mostrarPreco: boolean, titulo: string): Promise<string> {
  if (f.modo !== 'selecao' && !f.colecaoId && mostrarPreco && !titulo.trim())
    return urlCatalogo(f.modo === 'novidades' ? 'novidades' : 'tudo');
  const slug = slugAleatorio();
  const { error } = await supabase.from('catalogos').insert({
    slug,
    titulo: titulo.trim() || null,
    modo: f.modo,
    colecao_id: f.colecaoId,
    pecas: f.modo === 'selecao' ? f.selecionadas : [],
    mostrar_preco: mostrarPreco,
  });
  if (error) throw error;
  return urlCatalogo(slug);
}

export function mensagemQueroEsta(p: Pick<PecaCatalogo, 'codigo' | 'descricao' | 'preco' | 'preco_promocional'>): string {
  const preco = p.preco_promocional ?? p.preco;
  return `Oi! Vi no catálogo e quero esta peça: *${p.codigo}* – ${textoBonito(p.descricao)}${preco ? ` (${formatarMoeda(preco)})` : ''}. Ainda tem?`;
}

export function linkQueroEsta(whatsapp: string | null | undefined, p: Parameters<typeof mensagemQueroEsta>[0]): string {
  return linkWhatsApp(whatsapp, mensagemQueroEsta(p));
}

// ---------------------------------------------------------------------
// PDF (gerado no aparelho com jsPDF)
// ---------------------------------------------------------------------
type Cor = [number, number, number];
const FUNDO: Cor = [248, 250, 252];
const LINHA: Cor = [226, 232, 240];
const DESTAQUE: Cor = [15, 118, 110];
const DESTAQUE_CLARO: Cor = [204, 236, 232];
const TINTA: Cor = [30, 41, 59];
const SUAVE: Cor = [100, 116, 139];
const BRANCO: Cor = [255, 255, 255];

export interface OpcoesPDF {
  titulo: string;
  layout: LayoutCatalogo;
  mostrarPreco: boolean;
  colecao: string | null;
  onProgresso?: (feito: number, total: number) => void;
}

function telefoneFormatado(t: string | null | undefined): string {
  const d = (t ?? '').replace(/\D/g, '');
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return t ?? '';
}

async function imagemDeUrl(url: string): Promise<HTMLImageElement | ImageBitmap> {
  const local = url.startsWith('data:') || url.startsWith('blob:');
  // Parâmetro extra: evita a cópia "opaca" que o service worker guarda das miniaturas
  // (imagem opaca não pode ser desenhada no canvas para virar PDF).
  const r = await fetch(local ? url : `${url}${url.includes('?') ? '&' : '?'}pdf=1`, local ? undefined : { mode: 'cors' });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const blob = await r.blob();
  // SVG não passa pelo createImageBitmap em todos os navegadores: vai pelo <img>.
  if ('createImageBitmap' in window && !blob.type.startsWith('image/svg')) return createImageBitmap(blob);
  const img = new Image();
  img.src = URL.createObjectURL(blob);
  await img.decode();
  return img;
}

/** Foto recortada para preencher a moldura (como object-fit: cover), em JPEG. */
async function fotoRecortada(caminho: string, largPx: number, altPx: number): Promise<string | null> {
  try {
    const img = await imagemDeUrl(urlFoto(caminho));
    const iw = img.width;
    const ih = img.height;
    const escala = Math.max(largPx / iw, altPx / ih);
    const sw = largPx / escala;
    const sh = altPx / escala;
    const c = document.createElement('canvas');
    c.width = largPx;
    c.height = altPx;
    const ctx = c.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, (iw - sw) / 2, (ih - sh) / 2, sw, sh, 0, 0, largPx, altPx);
    if ('close' in img) img.close();
    return c.toDataURL('image/jpeg', 0.82);
  } catch {
    return null;
  }
}

/** Baixa as fotos em paralelo (6 por vez), avisando o progresso. */
async function prepararFotos(
  pecas: PecaCatalogo[],
  usarGrande: boolean,
  largPx: number,
  altPx: number,
  progresso?: (feito: number, total: number) => void,
): Promise<(string | null)[]> {
  const saida: (string | null)[] = new Array(pecas.length).fill(null);
  let feito = 0;
  progresso?.(0, pecas.length);
  for (let k = 0; k < pecas.length; k += 6) {
    await Promise.all(
      pecas.slice(k, k + 6).map(async (p, j) => {
        const caminho = (usarGrande ? p.foto : null) ?? p.foto_mini ?? p.foto;
        if (caminho) saida[k + j] = await fotoRecortada(caminho, largPx, altPx);
        feito++;
        progresso?.(feito, pecas.length);
      }),
    );
  }
  return saida;
}

/** Foto num quadro de cantos arredondados; sem foto, um quadro claro com aviso. */
function quadroFoto(pdf: jsPDF, foto: string | null, x: number, y: number, w: number, h: number) {
  if (foto) {
    pdf.addImage(foto, 'JPEG', x, y, w, h, undefined, 'FAST');
  } else {
    pdf.setFillColor(...DESTAQUE_CLARO);
    pdf.rect(x, y, w, h, 'F');
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(7);
    pdf.setTextColor(...SUAVE);
    pdf.text('FOTO EM BREVE', x + w / 2, y + h / 2, { align: 'center', charSpace: 0.6 });
  }
  pdf.setDrawColor(...LINHA);
  pdf.setLineWidth(0.3);
  pdf.roundedRect(x, y, w, h, 2, 2, 'S');
}

function fundo(pdf: jsPDF, cor: Cor) {
  pdf.setFillColor(...cor);
  pdf.rect(0, 0, pdf.internal.pageSize.getWidth(), pdf.internal.pageSize.getHeight(), 'F');
}

function nomeLoja(cfg: ConfigLocal | undefined) {
  return cfg?.nome_loja || 'Minha Loja';
}

function capa(pdf: jsPDF, op: OpcoesPDF, cfg: ConfigLocal | undefined, total: number) {
  const L = pdf.internal.pageSize.getWidth();
  const A = pdf.internal.pageSize.getHeight();
  fundo(pdf, BRANCO);
  pdf.setFillColor(...DESTAQUE);
  pdf.rect(0, 0, L, 70, 'F');
  pdf.setTextColor(...BRANCO);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(12);
  pdf.text(nomeLoja(cfg).toUpperCase(), 20, 26, { charSpace: 1.2 });
  pdf.setFontSize(32);
  pdf.text(op.titulo, 20, 52);

  let y = 92;
  pdf.setTextColor(...TINTA);
  if (op.colecao && op.colecao !== op.titulo) {
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(15);
    pdf.text(`Coleção ${op.colecao}`, 20, y);
    y += 10;
  }
  const mes = new Date().toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(9);
  pdf.setTextColor(...SUAVE);
  pdf.text(`${mes.toUpperCase()}  ·  ${total} PEÇA${total === 1 ? '' : 'S'}`, 20, y, { charSpace: 0.6 });
  y += 18;

  const condicoes = separarCondicoes(cfg?.condicoes_pagamento);
  if (condicoes.length) {
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(10);
    pdf.setTextColor(...DESTAQUE);
    pdf.text('CONDIÇÕES', 20, y, { charSpace: 0.8 });
    y += 8;
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(12);
    pdf.setTextColor(...TINTA);
    for (const c of condicoes) {
      pdf.setFillColor(...DESTAQUE);
      pdf.circle(22, y - 1.3, 1, 'F');
      pdf.text(c, 27, y);
      y += 8;
    }
  }

  pdf.setDrawColor(...LINHA);
  pdf.setLineWidth(0.4);
  pdf.line(20, A - 40, L - 20, A - 40);
  pdf.setFontSize(10);
  pdf.setTextColor(...TINTA);
  if (cfg?.telefone) pdf.text(`Pedidos pelo WhatsApp ${telefoneFormatado(cfg.telefone)}`, 20, A - 30);
  if (cfg?.instagram) {
    pdf.setTextColor(...SUAVE);
    pdf.text(cfg.instagram, 20, A - 23);
  }
}

function precoTexto(p: PecaCatalogo): { de: string | null; por: string } | null {
  if (p.preco == null) return null;
  if (p.preco_promocional != null && p.preco_promocional < p.preco)
    return { de: formatarMoeda(p.preco), por: formatarMoeda(p.preco_promocional) };
  return { de: null, por: formatarMoeda(p.preco) };
}

function cortar(pdf: jsPDF, texto: string, largura: number): string {
  if (pdf.getTextWidth(texto) <= largura) return texto;
  let t = texto;
  while (t.length > 1 && pdf.getTextWidth(`${t}…`) > largura) t = t.slice(0, -1);
  return `${t.trimEnd()}…`;
}

function rodape(pdf: jsPDF, cfg: ConfigLocal | undefined, pagina: number) {
  const L = pdf.internal.pageSize.getWidth();
  const A = pdf.internal.pageSize.getHeight();
  pdf.setDrawColor(...LINHA);
  pdf.setLineWidth(0.3);
  pdf.line(14, A - 20, L - 14, A - 20);
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(8);
  pdf.setTextColor(...SUAVE);
  const condicoes = separarCondicoes(cfg?.condicoes_pagamento).join('  ·  ');
  if (condicoes) pdf.text(cortar(pdf, condicoes, L - 60), 14, A - 14);
  pdf.text(
    [nomeLoja(cfg), cfg?.telefone ? telefoneFormatado(cfg.telefone) : null].filter(Boolean).join('  ·  '),
    14,
    A - 9,
  );
  pdf.text(String(pagina), L - 14, A - 9, { align: 'right' });
}

function cabecalho(pdf: jsPDF, op: OpcoesPDF) {
  const L = pdf.internal.pageSize.getWidth();
  pdf.setFillColor(...DESTAQUE);
  pdf.rect(0, 0, L, 4, 'F');
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(14);
  pdf.setTextColor(...TINTA);
  pdf.text(op.titulo, 14, 17);
  if (op.colecao && op.colecao !== op.titulo) {
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(9);
    pdf.setTextColor(...SUAVE);
    pdf.text(`Coleção ${op.colecao}`, L - 14, 17, { align: 'right' });
  }
}

/** 6 por página (2 colunas × 3 linhas): foto, código, nome e preço. */
function paginasGrade(pdf: jsPDF, pecas: PecaCatalogo[], fotos: (string | null)[], op: OpcoesPDF, cfg: ConfigLocal | undefined) {
  const L = pdf.internal.pageSize.getWidth();
  const M = 14;
  const GAP = 8;
  const W = (L - 2 * M - GAP) / 2; // 87
  const H = 64;
  const ALT_CEL = H + 19;
  const Y0 = 24;
  pecas.forEach((p, k) => {
    const i = k % 6;
    if (i === 0) {
      pdf.addPage();
      fundo(pdf, FUNDO);
      cabecalho(pdf, op);
      rodape(pdf, cfg, Math.floor(k / 6) + 1);
    }
    const col = i % 2;
    const lin = Math.floor(i / 2);
    const x = M + col * (W + GAP);
    const y = Y0 + lin * (ALT_CEL + 4);
    quadroFoto(pdf, fotos[k], x, y, W, H);

    let ty = y + H + 6;
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(10.5);
    pdf.setTextColor(...TINTA);
    const preco = op.mostrarPreco ? precoTexto(p) : null;
    const largPreco = preco ? pdf.getTextWidth(preco.por) + 4 : 0;
    pdf.text(cortar(pdf, textoBonito(p.descricao), W - largPreco), x, ty);
    if (preco) {
      pdf.setTextColor(...DESTAQUE);
      pdf.text(preco.por, x + W, ty, { align: 'right' });
    }
    ty += 5;
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(7.5);
    pdf.setTextColor(...SUAVE);
    pdf.text(`CÓD. ${p.codigo}`, x, ty, { charSpace: 0.4 });
    if (preco?.de) {
      pdf.text(`de ${preco.de}`, x + W, ty, { align: 'right' });
      const l = pdf.getTextWidth(preco.de);
      pdf.setDrawColor(...SUAVE);
      pdf.setLineWidth(0.2);
      pdf.line(x + W - l, ty - 1, x + W, ty - 1);
    }
  });
}

/** Uma por página: foto grande, nome, preço De/Por e código. */
function paginasDestaque(pdf: jsPDF, pecas: PecaCatalogo[], fotos: (string | null)[], op: OpcoesPDF, cfg: ConfigLocal | undefined) {
  const L = pdf.internal.pageSize.getWidth();
  const W = 150;
  const H = 180;
  pecas.forEach((p, k) => {
    pdf.addPage();
    fundo(pdf, FUNDO);
    cabecalho(pdf, op);
    rodape(pdf, cfg, k + 1);
    quadroFoto(pdf, fotos[k], (L - W) / 2, 26, W, H);
    let y = 26 + H + 14;
    const preco = op.mostrarPreco ? precoTexto(p) : null;
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(17);
    pdf.setTextColor(...TINTA);
    pdf.text(cortar(pdf, textoBonito(p.descricao), W), L / 2, y, { align: 'center' });
    y += 9;
    if (preco) {
      pdf.setFontSize(16);
      pdf.setTextColor(...DESTAQUE);
      pdf.text(preco.por, L / 2, y, { align: 'center' });
      if (preco.de && p.preco && p.preco_promocional != null) {
        const pct = Math.round((1 - p.preco_promocional / p.preco) * 100);
        y += 6;
        pdf.setFont('helvetica', 'normal');
        pdf.setFontSize(9);
        pdf.setTextColor(...SUAVE);
        pdf.text(`de ${preco.de} · ${pct}% off`, L / 2, y, { align: 'center' });
      }
      y += 7;
    }
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(8);
    pdf.setTextColor(...SUAVE);
    pdf.text(`CÓD. ${p.codigo}`, L / 2, y, { align: 'center', charSpace: 0.5 });
  });
}

export async function gerarCatalogoPDF(pecas: PecaCatalogo[], op: OpcoesPDF, cfg: ConfigLocal | undefined): Promise<Blob> {
  const destaque = op.layout === 'destaque';
  // ~6 px/mm: nítido no celular e leve (cada foto ~40–90 KB)
  const fotos = await prepararFotos(pecas, destaque, destaque ? 900 : 522, destaque ? 1080 : 384, op.onProgresso);
  const pdf = new jsPDF({ unit: 'mm', format: 'a4', compress: true });
  capa(pdf, op, cfg, pecas.length);
  if (destaque) paginasDestaque(pdf, pecas, fotos, op, cfg);
  else paginasGrade(pdf, pecas, fotos, op, cfg);
  return pdf.output('blob');
}
