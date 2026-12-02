/**
 * Relatórios: lucro, peças (mais vendidas e paradas), fluxo de caixa e
 * clientes. As contas são feitas no banco (funções relatorio_*). Tudo online.
 */
import { primeiroNome } from './cobranca';
import { aba, type Coluna, type Valor } from './exportar';
import type { ConfigLocal } from './local';
import { supabase } from './supabase';
import { linkWhatsApp } from './venda';

export interface LinhaLucro {
  mes: string;
  vendas: number;
  bruto: number;
  descontos: number;
  faturamento: number;
  custo: number;
  taxas: number;
  recebido: number;
}

/** Um mês do relatório de lucro. */
export interface MesLucro {
  mes: string;
  vendas: number;
  faturamento: number;
  descontos: number;
  custo: number;
  taxas: number;
  lucro: number;
  recebido: number;
}

export interface PecaVendida {
  peca_id: string | null;
  codigo: string;
  descricao: string;
  categoria: string | null;
  quantidade: number;
  valor: number;
  custo: number;
  estoque: number | null;
  ultima_venda: string;
}

export interface CategoriaVendida {
  categoria: string;
  quantidade: number;
  valor: number;
  custo: number;
  pecas: number;
}

export interface RelPecas {
  pecas: PecaVendida[];
  categorias: CategoriaVendida[];
  total_pecas: number;
  total_valor: number;
}

export interface PecaParada {
  peca_id: string;
  codigo: string;
  descricao: string;
  categoria: string | null;
  estoque: number;
  custo: number;
  preco: number;
  data_entrada: string;
  ultima_venda: string | null;
  dias_parada: number;
}

export interface SemanaFluxo {
  semana: number;
  inicio: string | null;
  fim: string;
  parcelas: number;
  cartao: number;
  contas: number;
}

export interface ClienteRel {
  cliente_id: string;
  nome: string;
  telefone: string | null;
  compras: number;
  total: number;
  ticket: number;
  primeira: string;
  ultima: string;
  compras_total: number;
  total_geral: number;
}

function erro(e: { message: string; code?: string }): Error {
  if (e.code === 'PGRST202' || /relatorio_|itens_vendidos/.test(e.message))
    return new Error('Falta rodar a migração dos relatórios no Supabase.');
  return new Error(e.message);
}

const n = (v: unknown) => Number(v ?? 0);

async function rpc<T>(funcao: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(funcao, args);
  if (error) throw erro(error);
  return data as T;
}

export async function buscarLucro(de: string, ate: string): Promise<MesLucro[]> {
  const linhas = await rpc<LinhaLucro[]>('relatorio_lucro', { p_de: de, p_ate: ate });
  const meses = new Map<string, MesLucro>();
  for (const l of linhas ?? []) {
    const m = meses.get(l.mes) ?? ({ mes: l.mes, vendas: 0, faturamento: 0, descontos: 0, custo: 0, taxas: 0, lucro: 0, recebido: 0 } as MesLucro);
    m.vendas += n(l.vendas);
    m.faturamento += n(l.faturamento);
    m.descontos += n(l.descontos);
    m.custo += n(l.custo);
    m.taxas += n(l.taxas);
    m.recebido += n(l.recebido);
    meses.set(l.mes, m);
  }
  return [...meses.values()]
    .map((m) => ({ ...m, lucro: Math.round((m.faturamento - m.custo - m.taxas) * 100) / 100 }))
    .sort((a, b) => a.mes.localeCompare(b.mes));
}

export async function buscarPecas(de: string, ate: string): Promise<RelPecas> {
  const r = await rpc<RelPecas>('relatorio_pecas', { p_de: de, p_ate: ate });
  return {
    pecas: (r?.pecas ?? []).map((p) => ({ ...p, quantidade: n(p.quantidade), valor: n(p.valor), custo: n(p.custo) })),
    categorias: (r?.categorias ?? []).map((c) => ({ ...c, quantidade: n(c.quantidade), valor: n(c.valor), custo: n(c.custo) })),
    total_pecas: n(r?.total_pecas),
    total_valor: n(r?.total_valor),
  };
}

export async function buscarParadas(dias: number): Promise<PecaParada[]> {
  const r = await rpc<PecaParada[]>('relatorio_paradas', { p_dias: dias });
  return (r ?? []).map((p) => ({ ...p, custo: n(p.custo), preco: n(p.preco) }));
}

export async function buscarFluxo(semanas = 8): Promise<SemanaFluxo[]> {
  const r = await rpc<SemanaFluxo[]>('relatorio_fluxo', { p_semanas: semanas });
  return (r ?? []).map((s) => ({ ...s, parcelas: n(s.parcelas), cartao: n(s.cartao), contas: n(s.contas) }));
}

export async function buscarClientes(de: string, ate: string): Promise<ClienteRel[]> {
  const r = await rpc<ClienteRel[]>('relatorio_clientes', { p_de: de, p_ate: ate });
  return (r ?? []).map((c) => ({
    ...c,
    compras: n(c.compras),
    total: n(c.total),
    ticket: n(c.ticket),
    compras_total: n(c.compras_total),
    total_geral: n(c.total_geral),
  }));
}

// ---------------------------------------------------------------------
// Sumidas: mensagem do WhatsApp
// ---------------------------------------------------------------------
export const MENSAGEM_SUMIDA_PADRAO =
  'Olá, {nome}! Aqui é da {loja}. Chegaram peças novas desde a sua última compra. ' +
  'Quer receber o catálogo?';

export function mesesDesde(iso: string, hoje = new Date()): number {
  const d = new Date(`${iso.slice(0, 10)}T12:00:00`);
  return Math.max(0, (hoje.getFullYear() - d.getFullYear()) * 12 + hoje.getMonth() - d.getMonth());
}

export function linkSumida(c: ClienteRel, cfg: ConfigLocal | undefined): string {
  const modelo = cfg?.mensagem_sumida || MENSAGEM_SUMIDA_PADRAO;
  const valores: Record<string, string> = {
    '{nome}': primeiroNome(c.nome),
    '{loja}': cfg?.nome_loja ?? 'Minha Loja',
    '{meses}': String(mesesDesde(c.ultima)),
  };
  let texto = modelo;
  for (const [k, v] of Object.entries(valores)) texto = texto.split(k).join(v);
  return linkWhatsApp(c.telefone, texto.trim());
}

// ---------------------------------------------------------------------
// Períodos
// ---------------------------------------------------------------------
export type Periodo = 'mes' | '3m' | '12m' | 'ano' | 'tudo' | 'outro';

export const PERIODOS: { valor: Periodo; rotulo: string }[] = [
  { valor: 'mes', rotulo: 'Este mês' },
  { valor: '3m', rotulo: '3 meses' },
  { valor: '12m', rotulo: '12 meses' },
  { valor: 'ano', rotulo: 'Este ano' },
  { valor: 'tudo', rotulo: 'Tudo' },
  { valor: 'outro', rotulo: 'Escolher' },
];

function iso(d: Date): string {
  const p = (x: number) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Datas (de, até) do período. "3 meses" e "12 meses" contam o mês atual. */
export function datasDoPeriodo(p: Periodo, hoje = new Date()): { de: string; ate: string } {
  const ate = iso(hoje);
  const y = hoje.getFullYear();
  const m = hoje.getMonth();
  switch (p) {
    case 'mes':
      return { de: iso(new Date(y, m, 1)), ate };
    case '3m':
      return { de: iso(new Date(y, m - 2, 1)), ate };
    case 'ano':
      return { de: `${y}-01-01`, ate };
    case 'tudo':
      return { de: '2015-01-01', ate };
    default:
      return { de: iso(new Date(y, m - 11, 1)), ate };
  }
}

/** Primeiro dia do mês anterior ao de `de` (para comparar o 1º mês do período). */
export function mesAnterior(de: string): string {
  const [a, m] = de.split('-').map(Number);
  return iso(new Date(a, m - 2, 1));
}

const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
export function rotuloMes(isoMes: string, comAno = true): string {
  const [a, m] = isoMes.split('-').map(Number);
  return comAno ? `${MESES[m - 1]}/${String(a).slice(2)}` : MESES[m - 1];
}

export function dataBR(isoData: string | null | undefined): string {
  if (!isoData) return '—';
  return isoData.slice(0, 10).split('-').reverse().join('/');
}

// ---------------------------------------------------------------------
// Excel
// ---------------------------------------------------------------------
const dia = (v: string | null | undefined) => (v ? new Date(`${v.slice(0, 10)}T12:00:00`) : null);

export interface DadosExportar {
  de: string;
  ate: string;
  lucro?: MesLucro[];
  pecas?: RelPecas;
  paradas?: { dias: number; lista: PecaParada[] };
  fluxo?: SemanaFluxo[];
  clientes?: ClienteRel[];
}

export async function exportarRelatorio(d: DadosExportar): Promise<{ blob: Blob; nome: string }> {
  const abas = [];
  if (d.lucro)
    abas.push(
      aba(
        'Lucro por mês',
        [
          { titulo: 'Mês', tipo: 'texto' },
          { titulo: 'Vendas', tipo: 'numero', largura: 8 },
          { titulo: 'Faturado', tipo: 'moeda' },
          { titulo: 'Descontos', tipo: 'moeda' },
          { titulo: 'Custo das peças', tipo: 'moeda' },
          { titulo: 'Taxas do cartão', tipo: 'moeda' },
          { titulo: 'Lucro', tipo: 'moeda' },
          { titulo: 'Recebido de fato', tipo: 'moeda' },
        ] as Coluna[],
        d.lucro.map((m): Valor[] => [
          rotuloMes(m.mes), m.vendas, m.faturamento, m.descontos, m.custo, m.taxas, m.lucro, m.recebido,
        ]),
      ),
    );
  if (d.pecas) {
    abas.push(
      aba(
        'Mais vendidas',
        [
          { titulo: 'Código', tipo: 'texto', largura: 10 },
          { titulo: 'Descrição', tipo: 'texto', largura: 34 },
          { titulo: 'Categoria', tipo: 'texto', largura: 16 },
          { titulo: 'Qtd vendida', tipo: 'numero' },
          { titulo: 'Valor', tipo: 'moeda' },
          { titulo: 'Custo', tipo: 'moeda' },
          { titulo: 'Estoque hoje', tipo: 'numero' },
          { titulo: 'Última venda', tipo: 'data' },
        ] as Coluna[],
        d.pecas.pecas.map((p): Valor[] => [p.codigo, p.descricao, p.categoria ?? '', p.quantidade, p.valor, p.custo, p.estoque, dia(p.ultima_venda)]),
      ),
      aba(
        'Por categoria',
        [
          { titulo: 'Categoria', tipo: 'texto', largura: 20 },
          { titulo: 'Qtd vendida', tipo: 'numero' },
          { titulo: 'Valor', tipo: 'moeda' },
          { titulo: 'Custo', tipo: 'moeda' },
          { titulo: 'Peças diferentes', tipo: 'numero' },
        ] as Coluna[],
        d.pecas.categorias.map((c): Valor[] => [c.categoria, c.quantidade, c.valor, c.custo, c.pecas]),
      ),
    );
  }
  if (d.paradas)
    abas.push(
      aba(
        `Paradas ${d.paradas.dias} dias`,
        [
          { titulo: 'Código', tipo: 'texto', largura: 10 },
          { titulo: 'Descrição', tipo: 'texto', largura: 34 },
          { titulo: 'Categoria', tipo: 'texto', largura: 16 },
          { titulo: 'Estoque', tipo: 'numero', largura: 8 },
          { titulo: 'Custo un.', tipo: 'moeda' },
          { titulo: 'Preço', tipo: 'moeda' },
          { titulo: 'Entrada', tipo: 'data' },
          { titulo: 'Última venda', tipo: 'data' },
          { titulo: 'Dias parada', tipo: 'numero' },
        ] as Coluna[],
        d.paradas.lista.map((p): Valor[] => [
          p.codigo, p.descricao, p.categoria ?? '', p.estoque, p.custo, p.preco, dia(p.data_entrada), dia(p.ultima_venda), p.dias_parada,
        ]),
      ),
    );
  if (d.fluxo)
    abas.push(
      aba(
        'Fluxo de caixa',
        [
          { titulo: 'Semana', tipo: 'texto', largura: 22 },
          { titulo: 'Crediário a receber', tipo: 'moeda', largura: 18 },
          { titulo: 'Cartão a cair', tipo: 'moeda' },
          { titulo: 'Contas a pagar', tipo: 'moeda' },
          { titulo: 'Saldo da semana', tipo: 'moeda' },
        ] as Coluna[],
        d.fluxo.map((s): Valor[] => [
          s.semana === 0 ? 'Atrasado' : `${dataBR(s.inicio)} a ${dataBR(s.fim)}`,
          s.parcelas, s.cartao, s.contas, s.parcelas + s.cartao - s.contas,
        ]),
      ),
    );
  if (d.clientes)
    abas.push(
      aba(
        'Clientes',
        [
          { titulo: 'Nome', tipo: 'texto', largura: 32 },
          { titulo: 'Telefone', tipo: 'texto' },
          { titulo: 'Compras no período', tipo: 'numero' },
          { titulo: 'Total no período', tipo: 'moeda' },
          { titulo: 'Ticket médio', tipo: 'moeda' },
          { titulo: 'Primeira compra', tipo: 'data' },
          { titulo: 'Última compra', tipo: 'data' },
          { titulo: 'Compras (sempre)', tipo: 'numero' },
          { titulo: 'Total (sempre)', tipo: 'moeda' },
        ] as Coluna[],
        d.clientes.map((c): Valor[] => [
          c.nome, c.telefone ?? '', c.compras, c.total, c.ticket, dia(c.primeira), dia(c.ultima), c.compras_total, c.total_geral,
        ]),
      ),
    );
  const { default: escrever } = await import('write-excel-file/browser');
  const blob = await escrever(abas as never).toBlob();
  return { blob, nome: `mostruario-relatorio-${d.de}-a-${d.ate}.xlsx` };
}

export function baixarArquivo(blob: Blob, nome: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = nome;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
