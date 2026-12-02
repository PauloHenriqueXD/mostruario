/**
 * Cobrança do crediário: multa e juros por atraso, "quem deve e quanto" e a
 * lista "Cobrar hoje" com a mensagem pronta para o WhatsApp.
 *
 * Multa e juros (limites legais: multa até 2%, juros até 1% ao mês):
 *  - Cada parcela guarda os percentuais combinados na venda (`multa_percentual`,
 *    `juros_mes_percentual`). Parcela sem percentual não tem encargo.
 *  - Só há encargo se a parcela está vencida (dias de atraso > 0).
 *  - Multa = saldo × multa%. Juros = saldo × (juros ao mês ÷ 30) × dias de atraso.
 *  - Pagamento parcial: o dinheiro paga o principal e os encargos na mesma
 *    proporção. O que sobra do principal continua acumulando a partir do
 *    vencimento, então o total cobrado é o mesmo que pagar tudo de uma vez.
 */
import { formatarMoeda } from './formato';
import { saldoParcela, type ConfigLocal, type LembreteLocal, type ParcelaLocal } from './local';
import { arred, linkWhatsApp } from './venda';

export const MULTA_MAXIMA = 2;
export const JUROS_MAXIMO = 1;

function diaUTC(iso: string): number {
  const [a, m, d] = iso.slice(0, 10).split('-').map(Number);
  return Date.UTC(a, m - 1, d);
}

/** Dias entre duas datas AAAA-MM-DD (b - a). */
export function diasEntre(a: string, b: string): number {
  return Math.round((diaUTC(b) - diaUTC(a)) / 86_400_000);
}

export function somarDias(iso: string, dias: number): string {
  return new Date(diaUTC(iso) + dias * 86_400_000).toISOString().slice(0, 10);
}

export function diasAtraso(vencimento: string, hoje: string): number {
  return Math.max(0, diasEntre(vencimento, hoje));
}

/** Percentual dentro do limite legal, com 2 casas (as checks do banco). */
export function limitarPercentual(v: number, maximo: number): number {
  if (!Number.isFinite(v) || v < 0) return 0;
  return Math.min(maximo, Math.round(v * 100) / 100);
}

/** Fator de encargos de uma parcela hoje: multa e juros por real de principal. */
export function fatorEncargos(p: Pick<ParcelaLocal, 'vencimento' | 'multa_percentual' | 'juros_mes_percentual'>, hoje: string) {
  const dias = diasAtraso(p.vencimento, hoje);
  if (dias <= 0) return { dias, multa: 0, juros: 0 };
  return {
    dias,
    multa: (p.multa_percentual ?? 0) / 100,
    juros: ((p.juros_mes_percentual ?? 0) / 100 / 30) * dias,
  };
}

/** Multa e juros sobre um principal. */
export function encargosSobre(principal: number, fator: { multa: number; juros: number }) {
  const multa = arred(principal * fator.multa);
  const juros = arred(principal * fator.juros);
  return { multa, juros };
}

/** Saldo da parcela com multa e juros de hoje. */
export function valorAtualizado(p: ParcelaLocal, hoje: string): { saldo: number; multa: number; juros: number; total: number; dias: number } {
  const saldo = saldoParcela(p);
  const f = fatorEncargos(p, hoje);
  const { multa, juros } = encargosSobre(saldo, f);
  return { saldo, multa, juros, total: arred(saldo + multa + juros), dias: f.dias };
}

/**
 * Divide o dinheiro dado a uma parcela entre principal, multa e juros,
 * na mesma proporção (sem passar do que a parcela deve).
 */
export function dividirDinheiro(dinheiro: number, principalDevido: number, fator: { multa: number; juros: number }) {
  const cheio = encargosSobre(principalDevido, fator);
  const total = arred(principalDevido + cheio.multa + cheio.juros);
  if (dinheiro >= total - 0.004) return { valor: principalDevido, multa: cheio.multa, juros: cheio.juros };
  const principal = arred(dinheiro / (1 + fator.multa + fator.juros));
  const multa = Math.min(cheio.multa, arred(principal * fator.multa));
  const juros = Math.max(0, arred(dinheiro - principal - multa));
  return { valor: principal, multa, juros };
}

// ---------------------------------------------------------------------
// Quem deve e quanto
// ---------------------------------------------------------------------
export interface Devedora {
  cliente_id: string;
  saldo: number;
  /** Saldo com multa e juros de hoje. */
  atualizado: number;
  vencido: number;
  /** Dias de atraso da parcela vencida mais antiga (0 = em dia). */
  dias_atraso: number;
  vence_hoje: number;
  proximo: string | null;
  parcelas: number;
}

export function devedoras(parcelas: ParcelaLocal[], hoje: string): Map<string, Devedora> {
  const m = new Map<string, Devedora>();
  for (const p of parcelas) {
    if (p.status !== 'aberta') continue;
    const s = saldoParcela(p);
    if (s <= 0.004) continue;
    const a = valorAtualizado(p, hoje);
    const d = m.get(p.cliente_id) ?? {
      cliente_id: p.cliente_id,
      saldo: 0,
      atualizado: 0,
      vencido: 0,
      dias_atraso: 0,
      vence_hoje: 0,
      proximo: null,
      parcelas: 0,
    };
    d.saldo = arred(d.saldo + s);
    d.atualizado = arred(d.atualizado + a.total);
    d.parcelas += 1;
    if (p.vencimento < hoje) {
      d.vencido = arred(d.vencido + s);
      d.dias_atraso = Math.max(d.dias_atraso, a.dias);
    } else {
      if (p.vencimento === hoje) d.vence_hoje = arred(d.vence_hoje + s);
      if (!d.proximo || p.vencimento < d.proximo) d.proximo = p.vencimento;
    }
    m.set(p.cliente_id, d);
  }
  return m;
}

// ---------------------------------------------------------------------
// Cobrar hoje
// ---------------------------------------------------------------------
/**
 * Cadência da cobrança, vinda de Ajustes: o lembrete avisa as parcelas que
 * vencem de hoje até daqui a N dias; no atraso, a cliente volta para a lista
 * M dias depois do último aviso.
 */
export function cadenciaCobranca(cfg: ConfigLocal | undefined) {
  return { lembreteDiasAntes: cfg?.lembrete_dias_antes ?? 3, atrasoRepetirDias: cfg?.atraso_repetir_dias ?? 5 };
}

export interface ItemCobrar {
  cliente_id: string;
  tipo: 'lembrete' | 'atraso';
  parcelas: ParcelaLocal[];
  /** Valor a pagar (no atraso, já com multa e juros). */
  valor: number;
  dias_atraso: number;
  vencimento: string; // o mais próximo (lembrete) ou o mais antigo (atraso)
  ultimo_aviso: string | null; // ISO
}

function diaLocal(iso: string): string {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * Quem cobrar hoje. Uma entrada por cliente: o atraso tem prioridade sobre o
 * lembrete. Depois de enviado, a cliente sai da lista (o lembrete vale para
 * as parcelas avisadas; o atraso volta depois da cadência configurada).
 */
export function listaCobrar(parcelas: ParcelaLocal[], lembretes: LembreteLocal[], hoje: string, cfg?: ConfigLocal): ItemCobrar[] {
  const { lembreteDiasAntes, atrasoRepetirDias } = cadenciaCobranca(cfg);
  const avisadas = new Set(lembretes.filter((l) => l.tipo === 'lembrete').flatMap((l) => l.parcelas));
  const ultimoAtraso = new Map<string, string>();
  for (const l of lembretes)
    if (l.tipo === 'atraso' && (!ultimoAtraso.has(l.cliente_id) || l.enviado_em > ultimoAtraso.get(l.cliente_id)!))
      ultimoAtraso.set(l.cliente_id, l.enviado_em);

  const limite = somarDias(hoje, lembreteDiasAntes);
  const porCliente = new Map<string, { vencidas: ParcelaLocal[]; proximas: ParcelaLocal[] }>();
  for (const p of parcelas) {
    if (p.status !== 'aberta' || saldoParcela(p) <= 0.004) continue;
    const g = porCliente.get(p.cliente_id) ?? { vencidas: [], proximas: [] };
    if (p.vencimento < hoje) g.vencidas.push(p);
    else if (p.vencimento <= limite && !avisadas.has(p.id)) g.proximas.push(p);
    porCliente.set(p.cliente_id, g);
  }

  const itens: ItemCobrar[] = [];
  for (const [cliente_id, g] of porCliente) {
    const ultimo = ultimoAtraso.get(cliente_id) ?? null;
    const podeAtraso = g.vencidas.length > 0 && (!ultimo || diasEntre(diaLocal(ultimo), hoje) >= atrasoRepetirDias);
    if (podeAtraso) {
      const ordenadas = [...g.vencidas].sort((a, b) => a.vencimento.localeCompare(b.vencimento));
      itens.push({
        cliente_id,
        tipo: 'atraso',
        parcelas: ordenadas,
        valor: arred(ordenadas.reduce((s, p) => s + valorAtualizado(p, hoje).total, 0)),
        dias_atraso: diasAtraso(ordenadas[0].vencimento, hoje),
        vencimento: ordenadas[0].vencimento,
        ultimo_aviso: ultimo,
      });
    } else if (g.proximas.length > 0) {
      const ordenadas = [...g.proximas].sort((a, b) => a.vencimento.localeCompare(b.vencimento));
      itens.push({
        cliente_id,
        tipo: 'lembrete',
        parcelas: ordenadas,
        valor: arred(ordenadas.reduce((s, p) => s + saldoParcela(p), 0)),
        dias_atraso: 0,
        vencimento: ordenadas[0].vencimento,
        ultimo_aviso: null,
      });
    }
  }
  // Atrasos primeiro (os mais antigos no topo), depois os lembretes pelo vencimento.
  return itens.sort(
    (a, b) =>
      Number(b.tipo === 'atraso') - Number(a.tipo === 'atraso') || b.dias_atraso - a.dias_atraso || a.vencimento.localeCompare(b.vencimento),
  );
}

// ---------------------------------------------------------------------
// Mensagens
// ---------------------------------------------------------------------
export const MENSAGEM_LEMBRETE_PADRAO =
  'Olá, {nome}! Lembrete da {loja}: estas parcelas vencem em breve.\n\n{parcelas}\n\n' +
  'Total: *{valor}*, vencimento {vencimento}.\n{pix}\nQualquer dúvida, é só responder.';

export const MENSAGEM_ATRASO_PADRAO =
  'Olá, {nome}! A {loja} identificou parcelas em aberto:\n\n{parcelas}\n\n' +
  'Valor atualizado: *{valor}*.\n{pix}\nSe já pagou, desconsidere. Para combinar outra data, é só responder.';

export const MARCADORES = ['{nome}', '{parcelas}', '{valor}', '{vencimento}', '{dias}', '{pix}', '{loja}'];

/** "MARIA DA SILVA" → "Maria" (nomes importados às vezes vêm em maiúsculas). */
export function primeiroNome(nome: string): string {
  const p = nome.trim().split(/\s+/)[0] ?? '';
  return p.charAt(0).toLocaleUpperCase('pt-BR') + p.slice(1).toLocaleLowerCase('pt-BR');
}

function dataBR(iso: string): string {
  const [a, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}/${a}`;
}

function linhaParcela(p: ParcelaLocal, hoje: string, atraso: boolean): string {
  const a = valorAtualizado(p, hoje);
  const base = `• Parcela ${p.numero}/${p.total_parcelas} · venc. ${dataBR(p.vencimento)} · ${formatarMoeda(a.saldo)}`;
  if (!atraso) return base;
  const enc = arred(a.multa + a.juros);
  return `${base}${enc > 0 ? ` + multa e juros ${formatarMoeda(enc)}` : ''} (${a.dias} dia${a.dias === 1 ? '' : 's'} de atraso)`;
}

export function mensagemCobranca(item: ItemCobrar, nomeCliente: string, cfg: ConfigLocal | undefined, hoje: string): string {
  const atraso = item.tipo === 'atraso';
  const modelo = (atraso ? cfg?.mensagem_atraso : cfg?.mensagem_lembrete) || (atraso ? MENSAGEM_ATRASO_PADRAO : MENSAGEM_LEMBRETE_PADRAO);
  const pix = cfg?.chave_pix?.trim() ? `Chave Pix: ${cfg.chave_pix.trim()}\n` : '';
  const valores: Record<string, string> = {
    '{nome}': primeiroNome(nomeCliente),
    '{parcelas}': item.parcelas.map((p) => linhaParcela(p, hoje, atraso)).join('\n'),
    '{valor}': formatarMoeda(item.valor),
    '{vencimento}': dataBR(item.vencimento),
    '{dias}': String(item.dias_atraso),
    '{pix}': pix,
    '{loja}': cfg?.nome_loja ?? 'Minha Loja',
  };
  let texto = modelo;
  for (const [k, v] of Object.entries(valores)) texto = texto.split(k).join(v);
  return texto.replace(/\n{3,}/g, '\n\n').trim();
}

export function linkCobranca(item: ItemCobrar, nome: string, telefone: string | null, cfg: ConfigLocal | undefined, hoje: string): string {
  return linkWhatsApp(telefone, mensagemCobranca(item, nome, cfg, hoje));
}
