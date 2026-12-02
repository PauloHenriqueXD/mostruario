/**
 * Correções: cancelar e editar venda, ajustar parcelas e estoque,
 * crédito da cliente. Tudo online: cada correção é uma função no banco que
 * faz tudo ou nada e grava o antes e o depois em `ajustes`.
 */
import { db, type FormaPagamento, type VendaLocal } from './local';
import { sincronizar } from './sincronizacao';
import { supabase } from './supabase';

interface VendaServidor {
  id: string;
  numero: number;
  data: string;
  cliente_id: string | null;
  subtotal: number;
  desconto: number;
  total: number;
  entrada: number;
  forma_pagamento: FormaPagamento;
  meio_id: string | null;
  bandeira: 'visa_master' | 'elo_amex' | null;
  parcelas_cartao: number | null;
  taxa_percentual: number | null;
  valor_liquido: number | null;
  observacoes: string | null;
  status: 'concluida' | 'cancelada';
  cancelada_em?: string | null;
  cancelada_motivo?: string | null;
  credito_usado?: number;
  substitui_venda_id?: string | null;
  substituida_por_id?: string | null;
  cliente: {
    id: string;
    nome: string;
    telefone: string | null;
    cpf: string | null;
    endereco: string | null;
    numero: string | null;
    bairro: string | null;
    cidade: string | null;
    uf: string | null;
  } | null;
  meio: { nome: string } | null;
  venda_itens: {
    id: string;
    peca_id: string | null;
    descricao: string;
    quantidade: number;
    preco_unitario: number;
    custo_unitario: number;
    desconto: number;
    peca: { codigo: string; descricao: string } | null;
  }[];
  parcelas: {
    id: string;
    numero: number;
    total_parcelas: number;
    vencimento: string;
    valor: number;
    status: string;
    multa_percentual: number;
    juros_mes_percentual: number;
  }[];
  assinaturas?: { imagem: string; ativo: boolean }[];
}

const CAMPOS_BASE =
  'id, numero, data, cliente_id, subtotal, desconto, total, entrada, forma_pagamento, meio_id, bandeira, parcelas_cartao, taxa_percentual, valor_liquido, observacoes, status, ' +
  'cliente:clientes(id, nome, telefone, cpf, endereco, numero, bairro, cidade, uf), meio:meios_cobranca(nome), ' +
  'venda_itens(id, peca_id, descricao, quantidade, preco_unitario, custo_unitario, desconto, peca:pecas(codigo, descricao)), ' +
  'parcelas(id, numero, total_parcelas, vencimento, valor, status, multa_percentual, juros_mes_percentual)';
const CAMPOS_FASE4 = ', cancelada_em, cancelada_motivo, credito_usado, substitui_venda_id, substituida_por_id';

async function numeroDe(id: string | null | undefined): Promise<{ id: string; numero: number | null } | null> {
  if (!id) return null;
  const { data } = await supabase.from('vendas').select('numero').eq('id', id).maybeSingle();
  return { id, numero: (data as { numero: number } | null)?.numero ?? null };
}

/** Converte a venda do servidor no formato do aparelho (para a tela e os PDFs). */
function paraLocal(v: VendaServidor, assinatura: string | null): VendaLocal {
  return {
    id: v.id,
    codigo: v.id.replace(/-/g, '').slice(0, 6).toUpperCase(),
    numero: v.numero,
    data: v.data,
    cliente: v.cliente,
    cliente_novo: false,
    itens: v.venda_itens.map((i) => {
      const codigo = i.peca?.codigo ?? '';
      const descricao = codigo && i.descricao.startsWith(`${codigo} `) ? i.descricao.slice(codigo.length + 1) : i.descricao;
      return {
        id: i.id,
        peca_id: i.peca_id,
        codigo,
        descricao,
        quantidade: i.quantidade,
        preco_unitario: Number(i.preco_unitario),
        custo_unitario: Number(i.custo_unitario),
        desconto: Number(i.desconto),
      };
    }),
    subtotal: Number(v.subtotal),
    desconto: Number(v.desconto),
    total: Number(v.total),
    entrada: Number(v.entrada),
    forma_pagamento: v.forma_pagamento,
    meio_id: v.meio_id,
    meio_nome: v.meio?.nome ?? null,
    bandeira: v.bandeira,
    parcelas_cartao: v.parcelas_cartao,
    taxa_percentual: v.taxa_percentual == null ? null : Number(v.taxa_percentual),
    valor_liquido: v.valor_liquido == null ? null : Number(v.valor_liquido),
    parcelas: [...v.parcelas]
      .sort((a, b) => a.numero - b.numero)
      .map((p) => ({
        id: p.id,
        numero: p.numero,
        total_parcelas: p.total_parcelas,
        vencimento: p.vencimento,
        valor: Number(p.valor),
        paga: p.status === 'paga' && p.numero === 1 && Number(v.entrada) > 0,
        multa_percentual: Number(p.multa_percentual),
        juros_mes_percentual: Number(p.juros_mes_percentual),
      })),
    observacoes: v.observacoes ?? '',
    assinatura,
    situacao: 'enviada',
    avisos: [],
    erro: null,
    credito_usado: Number(v.credito_usado ?? 0),
    cancelada: v.status === 'cancelada' ? { em: v.cancelada_em ?? v.data, motivo: v.cancelada_motivo ?? '' } : null,
    do_servidor: true,
  };
}

/** Busca uma venda no servidor (qualquer aparelho). Null se não existe. */
export async function buscarVendaServidor(id: string): Promise<VendaLocal | null> {
  let r = await supabase.from('vendas').select(CAMPOS_BASE + CAMPOS_FASE4).eq('id', id).maybeSingle();
  // Sem a migração mais recente as colunas novas não existem: busca só as de antes.
  if (r.error && /cancelada_em|credito_usado|substitu/.test(r.error.message))
    r = await supabase.from('vendas').select(CAMPOS_BASE).eq('id', id).maybeSingle();
  if (r.error) throw new Error(r.error.message);
  if (!r.data) return null;
  const v = r.data as unknown as VendaServidor;
  const { data: ass } = await supabase.from('assinaturas').select('imagem').eq('venda_id', id).eq('ativo', true).limit(1);
  const local = paraLocal(v, (ass as { imagem: string }[] | null)?.[0]?.imagem ?? null);
  local.substitui = await numeroDe(v.substitui_venda_id);
  local.substituida_por = await numeroDe(v.substituida_por_id);
  return local;
}

export interface VendaResumo {
  id: string;
  numero: number;
  data: string;
  total: number;
  forma_pagamento: string;
  status: string;
  cliente: { nome: string } | null;
}

/** Vendas do servidor (todas as feitas em qualquer aparelho), as mais novas primeiro. */
export async function listarVendasServidor(busca: string, limite = 100): Promise<VendaResumo[]> {
  const termo = busca.trim();
  const campos = 'id, numero, data, total, forma_pagamento, status, cliente:clientes(nome)';
  let q;
  if (/^\d+$/.test(termo)) q = supabase.from('vendas').select(campos).eq('numero', Number(termo));
  else if (termo)
    q = supabase
      .from('vendas')
      .select('id, numero, data, total, forma_pagamento, status, cliente:clientes!inner(nome)')
      .ilike('cliente.nome', `%${termo}%`);
  else q = supabase.from('vendas').select(campos);
  const { data, error } = await q.order('data', { ascending: false }).limit(limite);
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as VendaResumo[];
}

export interface PreviaCancelamento {
  numero: number;
  status: string;
  total: number;
  forma_pagamento: string;
  cliente_id: string | null;
  recebido_dinheiro: number;
  recebido_credito: number;
  credito_cliente: number;
  pecas: number;
  parcelas_abertas: number;
  saldo_aberto: number;
  renegociadas: number;
  cartao: { liquido: number; data_prevista: string; conferido: boolean } | null;
}

function erroAmigavel(e: { message: string; code?: string }): Error {
  if (e.code === 'PGRST202') return new Error('Falta rodar a migração das correções no Supabase.');
  return new Error(e.message);
}

export async function previaCancelamento(id: string): Promise<PreviaCancelamento> {
  const { data, error } = await supabase.rpc('previa_cancelamento', { p_id: id });
  if (error) throw erroAmigavel(error);
  const p = data as PreviaCancelamento;
  return {
    ...p,
    total: Number(p.total),
    recebido_dinheiro: Number(p.recebido_dinheiro),
    recebido_credito: Number(p.recebido_credito),
    credito_cliente: Number(p.credito_cliente),
    pecas: Number(p.pecas),
    saldo_aberto: Number(p.saldo_aberto),
  };
}

export async function cancelarVenda(id: string, motivo: string, destino: 'estornar' | 'credito' | null) {
  const { data, error } = await supabase.rpc('cancelar_venda', { p_id: id, p_motivo: motivo, p_destino: destino });
  if (error) throw erroAmigavel(error);
  const local = await db.vendas.get(id);
  if (local) await db.vendas.update(id, { cancelada: { em: new Date().toISOString(), motivo } });
  await sincronizar();
  return data as { credito: number; pecas: number; estornado: number };
}

/** Chama uma função de correção e atualiza os dados do aparelho. */
export async function corrigir<T = unknown>(funcao: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(funcao, args);
  if (error) throw erroAmigavel(error);
  await sincronizar();
  return data as T;
}

export const TIPOS_AJUSTE_ESTOQUE = [
  { valor: 'contagem', rotulo: 'Contagem' },
  { valor: 'perda', rotulo: 'Perda' },
  { valor: 'quebra', rotulo: 'Quebra' },
  { valor: 'outro', rotulo: 'Outro' },
] as const;
export type TipoAjusteEstoque = (typeof TIPOS_AJUSTE_ESTOQUE)[number]['valor'];
