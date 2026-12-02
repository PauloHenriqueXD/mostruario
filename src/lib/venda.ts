/** Regras da venda: parcelas, taxas de cartão, textos e WhatsApp. */
import { formatarMoeda } from './formato';
import { codigoCurto, type ConfigLocal, type MeioLocal, type ParcelaVenda, type TaxaLocal, type VendaLocal } from './local';

/**
 * Limites da venda, vindos de Ajustes (tabela configuracoes). Os valores
 * abaixo só valem enquanto a configuração ainda não chegou ao aparelho.
 */
export function regrasVenda(cfg: ConfigLocal | undefined) {
  return {
    maxParcelasCartao: cfg?.max_parcelas_cartao ?? 4,
    maxParcelasCrediario: cfg?.max_parcelas_crediario ?? 6,
    descontoAvista: cfg?.desconto_avista_percentual ?? 0,
  };
}

export function arred(n: number): number {
  return Math.round(n * 100) / 100;
}

export function rotuloVenda(v: Pick<VendaLocal, 'numero' | 'id'>): string {
  return v.numero ? `Venda nº ${v.numero}` : `Venda ${codigoCurto(v.id)}`;
}

/** Soma meses mantendo o dia (31/01 + 1 mês = 28/02). */
export function somarMeses(iso: string, meses: number): string {
  const [a, m, d] = iso.split('-').map(Number);
  const alvo = new Date(Date.UTC(a, m - 1 + meses, 1));
  const ultimoDia = new Date(Date.UTC(alvo.getUTCFullYear(), alvo.getUTCMonth() + 1, 0)).getUTCDate();
  alvo.setUTCDate(Math.min(d, ultimoDia));
  return alvo.toISOString().slice(0, 10);
}

/**
 * Parcelas do crediário. A entrada (se houver) vira a parcela 1, já paga, com vencimento hoje.
 * O restante é dividido em `quantidade` parcelas mensais; os centavos que sobram vão na primeira.
 */
export function calcularParcelas(
  total: number,
  entrada: number,
  quantidade: number,
  primeiroVencimento: string,
  hoje: string,
  formaEntrada: 'dinheiro' | 'pix',
): ParcelaVenda[] {
  const restante = arred(total - entrada);
  const temEntrada = entrada > 0;
  const totalParcelas = quantidade + (temEntrada ? 1 : 0);
  const lista: ParcelaVenda[] = [];
  if (temEntrada)
    lista.push({ id: crypto.randomUUID(), numero: 1, total_parcelas: totalParcelas, vencimento: hoje, valor: arred(entrada), paga: true, forma: formaEntrada });
  if (quantidade > 0 && restante > 0) {
    const base = Math.floor((restante / quantidade) * 100) / 100;
    const sobra = arred(restante - base * quantidade);
    for (let k = 0; k < quantidade; k++)
      lista.push({
        id: crypto.randomUUID(),
        numero: lista.length + 1,
        total_parcelas: totalParcelas,
        vencimento: somarMeses(primeiroVencimento, k),
        valor: arred(base + (k === 0 ? sobra : 0)),
        paga: false,
      });
  }
  return lista;
}

export function acharTaxa(
  taxas: TaxaLocal[],
  meioId: string,
  modalidade: 'debito' | 'credito',
  parcelas: number,
  bandeira: 'visa_master' | 'elo_amex' | null,
): TaxaLocal | undefined {
  const doMeio = taxas.filter((t) => t.meio_id === meioId && t.modalidade === modalidade && t.parcelas === parcelas);
  return doMeio.find((t) => t.bandeira === bandeira) ?? doMeio.find((t) => t.bandeira === 'todas') ?? doMeio[0];
}

const NOMES_FORMA: Record<string, string> = {
  dinheiro: 'Dinheiro',
  pix: 'Pix',
  cartao_debito: 'Cartão de débito',
  cartao_credito: 'Cartão de crédito',
  link: 'Link de pagamento',
  crediario: 'Crediário',
};

export function descreverPagamento(v: VendaLocal): string {
  const credito = v.credito_usado ?? 0;
  if (credito > 0) {
    const resto = arred(v.total - credito);
    const usado = `crédito de ${formatarMoeda(credito)}`;
    return resto <= 0 ? `Pago com ${usado}` : `${descreverForma({ ...v, total: resto, credito_usado: 0 })} + ${usado}`;
  }
  return descreverForma(v);
}

function descreverForma(v: VendaLocal): string {
  const nome = NOMES_FORMA[v.forma_pagamento] ?? v.forma_pagamento;
  switch (v.forma_pagamento) {
    case 'cartao_credito':
    case 'link': {
      const n = v.parcelas_cartao ?? 1;
      return `${nome}${v.meio_nome ? ` (${v.meio_nome})` : ''} · ${n === 1 ? 'à vista' : `${n}x de ${formatarMoeda(arred(v.total / n))}`}`;
    }
    case 'cartao_debito':
      return `${nome}${v.meio_nome ? ` (${v.meio_nome})` : ''}`;
    case 'crediario': {
      const abertas = v.parcelas.filter((p) => !p.paga);
      const entrada = v.entrada > 0 ? `entrada de ${formatarMoeda(v.entrada)} + ` : '';
      return `${nome} · ${entrada}${abertas.length}x`;
    }
    default:
      return nome;
  }
}

function dataCurta(iso: string): string {
  const [, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}`;
}

export function mensagemWhatsApp(v: VendaLocal, cfg: ConfigLocal | undefined): string {
  const primeiroNome = v.cliente?.nome.split(' ')[0] ?? '';
  const abertura = cfg?.whatsapp_venda
    ? cfg.whatsapp_venda.replace(/\{nome\}/g, primeiroNome)
    : `Olá${primeiroNome ? `, ${primeiroNome}` : ''}! Obrigado pela compra na ${cfg?.nome_loja ?? 'Minha Loja'}.`;
  const linhas = [abertura, '', `*${rotuloVenda(v)}*`];
  for (const i of v.itens) linhas.push(`• ${i.descricao}${i.quantidade > 1 ? ` (${i.quantidade}x)` : ''} — ${formatarMoeda(i.preco_unitario * i.quantidade)}`);
  if (v.desconto > 0) linhas.push(`Desconto: ${formatarMoeda(v.desconto)}`);
  linhas.push(`*Total: ${formatarMoeda(v.total)}*`, `Pagamento: ${descreverPagamento(v)}`);
  const abertas = v.parcelas.filter((p) => !p.paga);
  if (abertas.length) {
    linhas.push('', 'Parcelas:');
    for (const p of abertas) linhas.push(`${p.numero}/${p.total_parcelas} · ${dataCurta(p.vencimento)} · ${formatarMoeda(p.valor)}`);
  }
  return linhas.join('\n');
}

/** Link do WhatsApp com a mensagem pronta (abre a conversa da cliente, se tiver telefone). */
export function linkWhatsApp(telefone: string | null | undefined, texto: string): string {
  let d = (telefone ?? '').replace(/\D/g, '');
  if (d.length === 10 || d.length === 11) d = `55${d}`;
  return `https://wa.me/${d}?text=${encodeURIComponent(texto)}`;
}

/** Meios de cartão que aparecem na venda, na ordem de uso. */
export function meiosCartao(meios: MeioLocal[]): MeioLocal[] {
  const ordem = ['maquininha', 'link'];
  return meios
    .filter((m) => ordem.includes(m.tipo))
    .sort((a, b) => ordem.indexOf(a.tipo) - ordem.indexOf(b.tipo) || a.nome.localeCompare(b.nome));
}
