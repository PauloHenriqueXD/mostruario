/**
 * Banco local do aparelho (IndexedDB via Dexie).
 *
 * Guarda o que a vendedora precisa para vender sem internet (peças, clientes,
 * meios de cobrança, taxas e configurações) e as vendas feitas no aparelho,
 * com a fila de envio para o Supabase.
 */
import Dexie, { type Table } from 'dexie';

export interface PecaLocal {
  id: string;
  codigo: string;
  descricao: string;
  preco: number;
  preco_promocional: number | null;
  custo: number;
  estoque: number;
  categoria: string | null;
  categoria_id?: string | null;
  novidade?: boolean;
  data_entrada?: string;
  foto_mini: string | null; // caminho no bucket
  /** Texto normalizado para busca (código + descrição, sem acento). */
  busca: string;
}

export interface ClienteLocal {
  id: string;
  nome: string;
  apelido: string | null;
  telefone: string | null;
  cpf: string | null;
  endereco: string | null;
  numero: string | null;
  bairro: string | null;
  cidade: string | null;
  uf: string | null;
  busca: string;
  /** Cadastrada no aparelho e ainda não enviada. */
  nova?: boolean;
}

export interface MeioLocal {
  id: string;
  nome: string;
  tipo: string;
  prazo_recebimento_dias: number;
}

export interface TaxaLocal {
  id: string;
  meio_id: string;
  bandeira: 'todas' | 'visa_master' | 'elo_amex';
  modalidade: 'debito' | 'credito';
  parcelas: number;
  taxa_percentual: number;
}

export interface ConfigLocal {
  id: 1;
  nome_loja: string;
  telefone: string | null;
  instagram: string | null;
  politica_troca: string | null;
  /** "Como cuidar": um item por linha. */
  cuidados?: string | null;
  multa_percentual: number;
  juros_mes_percentual: number;
  nome_vendedora: string | null;
  documento: string | null;
  cidade: string | null;
  whatsapp_venda: string | null;
  /** Multa e juros valem por padrão nas novas vendas a crediário. */
  aplicar_encargos?: boolean;
  /** Regras de venda e cobrança (configuráveis em Ajustes). */
  max_parcelas_cartao?: number;
  max_parcelas_crediario?: number;
  desconto_avista_percentual?: number;
  lembrete_dias_antes?: number;
  atraso_repetir_dias?: number;
  /** Frase das condições de pagamento (catálogo e vitrine). */
  condicoes_pagamento?: string | null;
  chave_pix?: string | null;
  mensagem_lembrete?: string | null;
  mensagem_atraso?: string | null;
  /** WhatsApp para clientes sumidas (Relatórios). */
  mensagem_sumida?: string | null;
}

export type FormaPagamento = 'dinheiro' | 'pix' | 'cartao_debito' | 'cartao_credito' | 'link' | 'crediario';

export interface ItemVenda {
  id: string;
  peca_id: string | null;
  codigo: string;
  descricao: string;
  quantidade: number;
  preco_unitario: number;
  custo_unitario: number;
  desconto: number;
}

export interface ParcelaVenda {
  id: string;
  numero: number;
  total_parcelas: number;
  vencimento: string; // AAAA-MM-DD
  valor: number;
  paga: boolean;
  forma?: 'dinheiro' | 'pix';
  /** Multa (%) e juros ao mês (%) em caso de atraso, combinados nesta venda. */
  multa_percentual?: number;
  juros_mes_percentual?: number;
}

export type SituacaoEnvio = 'pendente' | 'enviada' | 'erro';

/** Venda feita no aparelho (cópia completa, para PDFs e reenvio). */
export interface VendaLocal {
  id: string;
  codigo: string; // curto, para mostrar antes de ter número
  numero: number | null; // número oficial, depois de enviada
  data: string; // ISO
  cliente: Pick<ClienteLocal, 'id' | 'nome' | 'telefone' | 'cpf' | 'endereco' | 'numero' | 'bairro' | 'cidade' | 'uf'> | null;
  cliente_novo: boolean;
  itens: ItemVenda[];
  subtotal: number;
  desconto: number;
  total: number;
  entrada: number;
  forma_pagamento: FormaPagamento;
  meio_id: string | null;
  meio_nome: string | null;
  bandeira: 'visa_master' | 'elo_amex' | null;
  parcelas_cartao: number | null;
  taxa_percentual: number | null;
  valor_liquido: number | null;
  parcelas: ParcelaVenda[];
  observacoes: string;
  assinatura: string | null; // data URL PNG
  situacao: SituacaoEnvio;
  avisos: string[];
  erro: string | null;
  /** Parte do total paga com o crédito da cliente. */
  credito_usado?: number;
  /** Cancelada no servidor. */
  cancelada?: { em: string; motivo: string } | null;
  /** "Editar venda": a venda original que esta substitui / a nova que substituiu esta. */
  substitui?: { id: string; numero: number | null } | null;
  substituida_por?: { id: string; numero: number | null } | null;
  /** Edição de uma venda: enviada pelo refazer_venda() em vez do registrar_venda(). */
  refazer?: { venda_id: string; motivo: string } | null;
  /** Carregada do servidor só para consulta (não está guardada no aparelho). */
  do_servidor?: boolean;
}

/** Parcela em aberto de uma cliente (cópia do servidor + as das vendas ainda não enviadas). */
export interface ParcelaLocal {
  id: string;
  venda_id: string | null;
  venda_numero: number | null;
  venda_codigo: string | null; // código curto, quando a venda ainda não tem número
  cliente_id: string;
  numero: number;
  total_parcelas: number;
  vencimento: string; // AAAA-MM-DD
  valor: number;
  valor_pago: number;
  desconto: number;
  status: 'aberta' | 'paga' | 'cancelada' | 'a_conferir';
  /** Saldo anterior conferido com a cliente (saldo importado) ou renegociação. */
  origem?: 'saldo_anterior' | 'renegociacao';
  multa_percentual?: number;
  juros_mes_percentual?: number;
}

/** Saldo importado por cliente (planilha de abertura): resumo e marca de conferida. */
export interface ImportadoLocal {
  cliente_id: string;
  /** Quanto a importação diz que está em aberto (só referência; não é cobrado). */
  aberto: number;
  parcelas_abertas: number;
  ultimo_vencimento: string | null;
  /** Quando o saldo foi conferido com a cliente (ISO), ou null. */
  conferido_em: string | null;
  conferido_valor: number | null;
}

/** Parcela do saldo anterior, como foi definida na conferência. */
export interface ParcelaSaldo {
  id: string;
  numero: number;
  total_parcelas: number;
  vencimento: string; // AAAA-MM-DD
  valor: number;
}

/** Conferência do saldo anterior feita no aparelho (para reenvio). */
export interface SaldoAnteriorLocal {
  id: string;
  cliente_id: string;
  cliente_nome: string;
  data: string; // ISO
  valor_total: number; // 0 = não deve nada
  observacoes: string;
  parcelas: ParcelaSaldo[];
  situacao: SituacaoEnvio;
  avisos: string[];
  erro: string | null;
}

export type FormaRecebimento = 'dinheiro' | 'pix' | 'cartao_debito' | 'cartao_credito';

/** Parte de um pagamento que abate uma parcela. */
export interface ItemPagamento {
  id: string; // id do recebimento
  parcela_id: string;
  rotulo: string; // ex.: "Venda nº 12 · 2/4 · venc. 10/01/2027"
  saldo_antes: number;
  /** Quanto abateu da parcela (sem multa e juros). */
  valor: number;
  desconto: number;
  /** Multa e juros cobrados nesta parcela (fazem parte do dinheiro recebido). */
  multa?: number;
  juros?: number;
  dias_atraso?: number;
}

/** Pagamento recebido no aparelho (cópia completa, para o recibo e reenvio). */
export interface PagamentoLocal {
  id: string;
  codigo: string;
  data: string; // ISO
  cliente_id: string;
  cliente: Pick<ClienteLocal, 'id' | 'nome' | 'telefone' | 'cpf'>;
  /** Dinheiro recebido (parcelas + multa + juros). */
  valor: number;
  desconto: number;
  multa?: number;
  juros?: number;
  /** Multa e juros dispensados neste pagamento. */
  encargos_dispensados?: number;
  forma: FormaRecebimento;
  observacoes: string;
  itens: ItemPagamento[];
  /** Saldo total em aberto da cliente depois deste pagamento. */
  saldo_restante: number;
  situacao: SituacaoEnvio;
  avisos: string[];
  erro: string | null;
  /** Desfeito no PC depois de enviado. */
  desfeito?: boolean;
}

/** Lembrete de cobrança enviado pelo WhatsApp (tira a cliente da lista "Cobrar hoje"). */
export interface LembreteLocal {
  id: string;
  cliente_id: string;
  tipo: 'lembrete' | 'atraso';
  parcelas: string[];
  valor: number;
  enviado_em: string; // ISO
  situacao: SituacaoEnvio;
}

/** Recebível de uma venda no cartão (o id é o da venda). */
export interface RecebivelLocal {
  id: string;
  venda_numero: number | null;
  venda_codigo: string | null;
  cliente_nome: string | null;
  adquirente: string;
  forma: string;
  parcelas_cartao: number | null;
  bruto: number;
  taxa_percentual: number | null;
  taxa_valor: number;
  liquido: number;
  data_venda: string; // ISO
  data_prevista: string; // AAAA-MM-DD
  conferido_em: string | null;
}

/** Conta a pagar em aberto (cópia para o resumo do dia, offline). */
export interface ContaLocal {
  id: string;
  descricao: string;
  fornecedor_id: string | null;
  fornecedor_nome: string | null;
  numero: number;
  total_parcelas: number;
  vencimento: string;
  valor: number;
  valor_pago: number;
}

/** Crédito da cliente (venda cancelada ou editada). */
export interface CreditoLocal {
  cliente_id: string;
  saldo: number;
}

export interface ItemFila {
  id?: number;
  tipo: 'venda' | 'assinatura' | 'pagamento' | 'saldo' | 'lembrete' | 'conferido';
  ref: string; // id da venda, do pagamento, da conferência de saldo, do lembrete ou do recebível
  criado_em: string;
  tentativas: number;
  erro: string | null;
  /** Dados extras do envio (ex.: conferido_em do recebível). */
  dados?: { conferido_em?: string | null };
}

export interface Meta {
  chave: string;
  valor: string;
}

class BancoLocal extends Dexie {
  pecas!: Table<PecaLocal, string>;
  clientes!: Table<ClienteLocal, string>;
  meios!: Table<MeioLocal, string>;
  taxas!: Table<TaxaLocal, string>;
  config!: Table<ConfigLocal, number>;
  vendas!: Table<VendaLocal, string>;
  fila!: Table<ItemFila, number>;
  meta!: Table<Meta, string>;
  parcelas!: Table<ParcelaLocal, string>;
  pagamentos!: Table<PagamentoLocal, string>;
  importados!: Table<ImportadoLocal, string>;
  saldos!: Table<SaldoAnteriorLocal, string>;
  lembretes!: Table<LembreteLocal, string>;
  recebiveis!: Table<RecebivelLocal, string>;
  contas!: Table<ContaLocal, string>;
  creditos!: Table<CreditoLocal, string>;

  constructor() {
    super('mostruario');
    this.version(1).stores({
      pecas: 'id, codigo, estoque',
      clientes: 'id, nome',
      meios: 'id',
      taxas: 'id, meio_id',
      config: 'id',
      vendas: 'id, data, situacao',
      fila: '++id, ref',
      meta: 'chave',
    });
    this.version(2).stores({
      parcelas: 'id, cliente_id, venda_id',
      pagamentos: 'id, data, situacao, cliente_id',
    });
    this.version(3).stores({
      importados: 'cliente_id',
      saldos: 'id, cliente_id, situacao',
    });
    this.version(4).stores({
      lembretes: 'id, cliente_id, situacao',
      recebiveis: 'id, data_prevista',
      contas: 'id, vencimento',
    });
    this.version(5).stores({
      creditos: 'cliente_id',
    });
  }
}

export const db = new BancoLocal();

/** Minúsculas e sem acento, para busca. */
export function normalizar(t: string): string {
  return t
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();
}

export function precoVenda(p: Pick<PecaLocal, 'preco' | 'preco_promocional'>): number {
  return p.preco_promocional ?? p.preco;
}

/** Saldo que falta pagar numa parcela. */
export function saldoParcela(p: Pick<ParcelaLocal, 'valor' | 'valor_pago' | 'desconto'>): number {
  return Math.round((p.valor - p.valor_pago - p.desconto) * 100) / 100;
}

/** Código curto e legível para a venda antes de ter número oficial. */
export function codigoCurto(id: string): string {
  return id.replace(/-/g, '').slice(0, 6).toUpperCase();
}

/** Pede ao navegador para não apagar os dados locais (importante no iPhone). */
export async function pedirArmazenamentoPersistente(): Promise<void> {
  try {
    if (navigator.storage?.persist && !(await navigator.storage.persisted())) await navigator.storage.persist();
  } catch {
    /* sem suporte: segue */
  }
}
