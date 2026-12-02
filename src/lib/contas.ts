/** Contas a pagar: tipos, leitura do servidor e regras de parcelamento. */
import { supabase } from './supabase';
import { arred, somarMeses } from './venda';

export interface Conta {
  id: string;
  lancamento_id: string;
  fornecedor_id: string | null;
  descricao: string;
  numero: number;
  total_parcelas: number;
  vencimento: string;
  valor: number;
  valor_pago: number;
  status: 'aberta' | 'paga' | 'cancelada';
  observacoes: string | null;
  fornecedor: { nome: string } | null;
}

export interface PagamentoConta {
  id: string;
  conta_id: string;
  data: string;
  valor: number;
  forma: string;
  observacoes: string | null;
  ativo: boolean;
  desfeito_motivo: string | null;
}

export interface FornecedorResumo {
  id: string;
  nome: string;
}

export const FORMAS_CONTA: { valor: string; rotulo: string }[] = [
  { valor: 'pix', rotulo: 'Pix' },
  { valor: 'boleto', rotulo: 'Boleto' },
  { valor: 'dinheiro', rotulo: 'Dinheiro' },
  { valor: 'cartao', rotulo: 'Cartão' },
  { valor: 'transferencia', rotulo: 'Transferência' },
  { valor: 'outro', rotulo: 'Outro' },
];

export function nomeFormaConta(f: string): string {
  return FORMAS_CONTA.find((x) => x.valor === f)?.rotulo ?? f;
}

export const CAMPOS_CONTA =
  'id, lancamento_id, fornecedor_id, descricao, numero, total_parcelas, vencimento, valor, valor_pago, status, observacoes, fornecedor:fornecedores(nome)';

export function saldoConta(c: Pick<Conta, 'valor' | 'valor_pago'>): number {
  return arred(Number(c.valor) - Number(c.valor_pago));
}

export function normalizarConta(c: Conta): Conta {
  return { ...c, valor: Number(c.valor), valor_pago: Number(c.valor_pago) };
}

export async function listarFornecedores(): Promise<FornecedorResumo[]> {
  const { data, error } = await supabase.from('fornecedores').select('id, nome').eq('ativo', true).order('nome');
  if (error) throw error;
  return data as FornecedorResumo[];
}

/** Divide o total em parcelas mensais; os centavos que sobram vão na primeira. */
export function parcelarConta(total: number, quantidade: number, primeiroVencimento: string) {
  const base = Math.floor((total / quantidade) * 100) / 100;
  const sobra = arred(total - base * quantidade);
  return Array.from({ length: quantidade }, (_, k) => ({
    id: crypto.randomUUID(),
    numero: k + 1,
    total_parcelas: quantidade,
    vencimento: somarMeses(primeiroVencimento, k),
    valor: arred(base + (k === 0 ? sobra : 0)),
  }));
}
