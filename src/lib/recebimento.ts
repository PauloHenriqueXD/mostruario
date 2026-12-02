/**
 * Regras do "Receber": como o dinheiro que a cliente trouxe abate as parcelas.
 *
 *  - Só entram parcelas "aberta" (as "a_conferir", importadas, ficam de fora).
 *  - O valor recebido abate da parcela mais antiga (vencimento) para a mais nova.
 *    Se não fecha uma parcela, ela fica aberta com o saldo que falta.
 *  - O desconto (só na quitação) abate a partir da ÚLTIMA parcela, de trás
 *    para a frente: as parcelas antigas são pagas cheias e o desconto sai do
 *    fim do carnê, como um abatimento por antecipar.
 *  - Valor + desconto maior que o saldo total: não deixa confirmar
 *    (não existe crédito da cliente por enquanto).
 *  - Parcela vencida com multa/juros combinados: o dinheiro paga o principal e
 *    os encargos na mesma proporção (ver cobranca.ts). "Dispensar" zera os
 *    encargos deste pagamento e o valor dispensado fica registrado.
 */
import { dividirDinheiro, encargosSobre, fatorEncargos } from './cobranca';
import { formatarMoeda, hojeISO } from './formato';
import { saldoParcela, type FormaRecebimento, type ParcelaLocal, type PagamentoLocal } from './local';
import { arred, linkWhatsApp } from './venda';

export const FORMAS_RECEBIMENTO: { valor: FormaRecebimento; rotulo: string }[] = [
  { valor: 'dinheiro', rotulo: 'Dinheiro' },
  { valor: 'pix', rotulo: 'Pix' },
  { valor: 'cartao_debito', rotulo: 'Débito' },
  { valor: 'cartao_credito', rotulo: 'Crédito' },
];

export function nomeFormaRecebimento(f: FormaRecebimento | 'credito' | 'perdao'): string {
  const nomes: Record<string, string> = {
    dinheiro: 'Dinheiro',
    pix: 'Pix',
    cartao_debito: 'Cartão de débito',
    cartao_credito: 'Cartão de crédito',
    credito: 'Crédito da cliente',
    perdao: 'Perdão de dívida',
  };
  return nomes[f] ?? f;
}

/** Parcelas que entram no Receber, da mais antiga para a mais nova. */
export function parcelasParaReceber(parcelas: ParcelaLocal[]): ParcelaLocal[] {
  return parcelas
    .filter((p) => p.status === 'aberta' && saldoParcela(p) > 0.004)
    .sort(
      (a, b) =>
        a.vencimento.localeCompare(b.vencimento) ||
        (a.venda_numero ?? 1e12) - (b.venda_numero ?? 1e12) ||
        a.numero - b.numero,
    );
}

export function rotuloParcela(p: ParcelaLocal): string {
  const venda = p.venda_numero
    ? `Venda nº ${p.venda_numero}`
    : p.venda_codigo
      ? `Venda ${p.venda_codigo}`
      : p.origem === 'renegociacao'
        ? 'Renegociação'
        : p.origem === 'saldo_anterior' || !p.venda_id
          ? 'Saldo anterior'
        : 'Parcela';
  const [a, m, d] = p.vencimento.split('-');
  return `${venda} · ${p.numero}/${p.total_parcelas} · venc. ${d}/${m}/${a}`;
}

export interface OpcoesEncargos {
  hoje?: string;
  /** Não cobrar multa e juros neste pagamento. */
  dispensar?: boolean;
}

export interface LinhaDistribuicao {
  parcela: ParcelaLocal;
  saldo: number;
  /** Abatido do principal. */
  valor: number;
  desconto: number;
  multa: number;
  juros: number;
  dias: number;
  /** Fator de encargos de hoje (zero se dispensado ou em dia). */
  fator: { multa: number; juros: number };
  /** Multa e juros sobre o principal que sobra depois do desconto (o que seria cobrado na quitação). */
  multa_cheia: number;
  juros_cheio: number;
}

/** Dinheiro que entra por uma linha: principal + multa + juros. */
export function dinheiroLinha(l: Pick<LinhaDistribuicao, 'valor' | 'multa' | 'juros'>): number {
  return arred(l.valor + l.multa + l.juros);
}

function linhasBase(parcelas: ParcelaLocal[], desconto: number, op: OpcoesEncargos): LinhaDistribuicao[] {
  const hoje = op.hoje ?? hojeISO();
  const linhas: LinhaDistribuicao[] = parcelasParaReceber(parcelas).map((p) => {
    const f = fatorEncargos(p, hoje);
    return {
      parcela: p,
      saldo: saldoParcela(p),
      valor: 0,
      desconto: 0,
      multa: 0,
      juros: 0,
      dias: f.dias,
      fator: op.dispensar ? { multa: 0, juros: 0 } : { multa: f.multa, juros: f.juros },
      multa_cheia: 0,
      juros_cheio: 0,
    };
  });
  let resto = arred(desconto);
  for (let k = linhas.length - 1; k >= 0 && resto > 0; k--) {
    const d = Math.min(resto, linhas[k].saldo);
    linhas[k].desconto = arred(d);
    resto = arred(resto - d);
  }
  for (const l of linhas) {
    const c = encargosSobre(arred(l.saldo - l.desconto), l.fator);
    l.multa_cheia = c.multa;
    l.juros_cheio = c.juros;
  }
  return linhas;
}

/**
 * Distribuição automática: o dinheiro vai das parcelas mais antigas para as
 * mais novas (cada uma paga principal, multa e juros na mesma proporção); o
 * desconto sai das mais novas para as mais antigas.
 */
export function distribuir(parcelas: ParcelaLocal[], valor: number, desconto: number, op: OpcoesEncargos = {}): LinhaDistribuicao[] {
  const linhas = linhasBase(parcelas, desconto, op);
  let resto = arred(valor);
  for (const l of linhas) {
    if (resto <= 0) break;
    const d = dividirDinheiro(resto, arred(l.saldo - l.desconto), l.fator);
    l.valor = d.valor;
    l.multa = d.multa;
    l.juros = d.juros;
    resto = arred(resto - dinheiroLinha(d));
  }
  return linhas;
}

/** Distribuição digitada na mão: quanto de dinheiro foi para cada parcela. */
export function distribuirManual(
  parcelas: ParcelaLocal[],
  dinheiroPorParcela: Record<string, number>,
  desconto: number,
  op: OpcoesEncargos = {},
): LinhaDistribuicao[] {
  return linhasBase(parcelas, desconto, op).map((l) => {
    const v = dinheiroPorParcela[l.parcela.id] ?? 0;
    if (!Number.isFinite(v)) return { ...l, valor: NaN };
    if (v <= 0) return l;
    // Acima do devido: a linha mostra o excesso (a tela recusa).
    const devido = arred(l.saldo - l.desconto + l.multa_cheia + l.juros_cheio);
    if (v > devido + 0.004) return { ...l, valor: arred(v - l.multa_cheia - l.juros_cheio), multa: l.multa_cheia, juros: l.juros_cheio };
    return { ...l, ...dividirDinheiro(v, arred(l.saldo - l.desconto), l.fator) };
  });
}

/** Quanto falta para quitar tudo (principal - desconto + multa e juros). */
export function totalQuitar(parcelas: ParcelaLocal[], desconto: number, op: OpcoesEncargos = {}): number {
  return arred(linhasBase(parcelas, desconto, op).reduce((s, l) => s + l.saldo - l.desconto + l.multa_cheia + l.juros_cheio, 0));
}

/** Multa e juros de hoje sobre todo o saldo em aberto. */
export function encargosEmAberto(parcelas: ParcelaLocal[], hoje = hojeISO()) {
  const linhas = linhasBase(parcelas, 0, { hoje });
  const multa = arred(linhas.reduce((s, l) => s + l.multa_cheia, 0));
  const juros = arred(linhas.reduce((s, l) => s + l.juros_cheio, 0));
  const vencidas = linhas.filter((l) => l.dias > 0);
  return {
    multa,
    juros,
    total: arred(multa + juros),
    original_vencido: arred(vencidas.reduce((s, l) => s + l.saldo, 0)),
  };
}

export function totalAberto(parcelas: ParcelaLocal[]): number {
  return arred(parcelasParaReceber(parcelas).reduce((s, p) => s + saldoParcela(p), 0));
}

/** Texto curto de uma linha da prévia: "quitada" ou "pagos X, faltam Y" (+ multa e juros). */
export function descreverLinha(l: { saldo: number; valor: number; desconto: number; multa?: number; juros?: number }): string {
  const abatido = arred(l.valor + l.desconto);
  const falta = arred(l.saldo - abatido);
  const desc = l.desconto > 0 ? ` (desconto ${formatarMoeda(l.desconto)})` : '';
  const enc = arred((l.multa ?? 0) + (l.juros ?? 0));
  const encTxt = enc > 0 ? ` + multa e juros ${formatarMoeda(enc)}` : '';
  if (falta <= 0.004) return `quitada · ${formatarMoeda(l.valor)}${encTxt}${desc}`;
  return `pagos ${formatarMoeda(l.valor)}${encTxt}${desc} · faltam ${formatarMoeda(falta)}`;
}

function dataBR(iso: string): string {
  const [a, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}/${a}`;
}

export function mensagemWhatsAppPagamento(p: PagamentoLocal, nomeLoja: string): string {
  const primeiro = p.cliente.nome.split(' ')[0] ?? '';
  const linhas = [
    `Oi${primeiro ? `, ${primeiro}` : ''}! Recebemos seu pagamento`,
    '',
    `*${formatarMoeda(p.valor)}* em ${nomeFormaRecebimento(p.forma).toLowerCase()} · ${dataBR(p.data)}`,
  ];
  if ((p.multa ?? 0) > 0) linhas.push(`Multa por atraso: ${formatarMoeda(p.multa)}`);
  if ((p.juros ?? 0) > 0) linhas.push(`Juros por atraso: ${formatarMoeda(p.juros)}`);
  if (p.desconto > 0) linhas.push(`Desconto: ${formatarMoeda(p.desconto)}`);
  linhas.push('');
  for (const i of p.itens) linhas.push(`• ${i.rotulo}: ${descreverLinha({ ...i, saldo: i.saldo_antes })}`);
  linhas.push(
    '',
    p.saldo_restante > 0.004 ? `Saldo em aberto: *${formatarMoeda(p.saldo_restante)}*` : '*Tudo quitado!* Obrigado',
    '',
    nomeLoja,
  );
  return linhas.join('\n');
}

export function linkWhatsAppPagamento(p: PagamentoLocal, nomeLoja: string): string {
  return linkWhatsApp(p.cliente.telefone, mensagemWhatsAppPagamento(p, nomeLoja));
}
