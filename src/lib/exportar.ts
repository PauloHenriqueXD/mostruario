/**
 * "Exportar tudo": baixa do Supabase os dados principais e monta um Excel
 * (.xlsx) com uma aba por assunto, para abrir sem depender do sistema.
 * Precisa de internet (lê direto do banco).
 */
import { supabase } from './supabase';

type Linha = Record<string, unknown>;

const PAGINA = 1000;

async function tudo(tabela: string, colunas: string, ordem: string): Promise<Linha[]> {
  const linhas: Linha[] = [];
  for (let de = 0; ; de += PAGINA) {
    const { data, error } = await supabase
      .from(tabela)
      .select(colunas)
      .order(ordem)
      .range(de, de + PAGINA - 1);
    if (error) throw new Error(`${tabela}: ${error.message}`);
    linhas.push(...((data ?? []) as unknown as Linha[]));
    if (!data || data.length < PAGINA) break;
  }
  return linhas;
}

/** pagamentos só existe depois da migração de pagamentos; sem ela, a aba sai vazia. */
async function talvez(tabela: string, colunas: string, ordem: string): Promise<Linha[]> {
  try {
    return await tudo(tabela, colunas, ordem);
  } catch {
    return [];
  }
}

const num = (v: unknown) => (v == null || v === '' ? null : Number(v));
const txt = (v: unknown) => (v == null ? '' : String(v));
const dia = (v: unknown) => (v ? new Date(`${String(v).slice(0, 10)}T12:00:00`) : null);
const momento = (v: unknown) => (v ? new Date(String(v)) : null);
const simNao = (v: unknown) => (v ? 'sim' : 'não');

const FORMAS: Record<string, string> = {
  dinheiro: 'Dinheiro',
  pix: 'Pix',
  cartao_debito: 'Cartão de débito',
  cartao_credito: 'Cartão de crédito',
  link: 'Link de pagamento',
  crediario: 'Crediário',
  misto: 'Misto',
};

export type Valor = string | number | boolean | Date | null;
export interface Coluna {
  titulo: string;
  tipo: 'texto' | 'numero' | 'moeda' | 'data' | 'datahora';
  largura?: number;
}

export function aba(nome: string, colunas: Coluna[], linhas: Valor[][]) {
  const cab = colunas.map((c) => ({ value: c.titulo, fontWeight: 'bold' as const, backgroundColor: '#E6F4F2' }));
  const corpo = linhas.map((l) =>
    l.map((v, k) => {
      const c = colunas[k];
      if (v === null || v === '') return null;
      if (c.tipo === 'moeda') return { value: Number(v), type: Number, format: '#,##0.00' };
      if (c.tipo === 'numero') return { value: Number(v), type: Number };
      if (c.tipo === 'data') return { value: v as Date, type: Date, format: 'dd/mm/yyyy' };
      if (c.tipo === 'datahora') return { value: v as Date, type: Date, format: 'dd/mm/yyyy hh:mm' };
      return { value: String(v), type: String };
    }),
  );
  return {
    sheet: nome,
    data: [cab, ...corpo],
    columns: colunas.map((c) => ({ width: c.largura ?? 14 })),
    stickyRowsCount: 1,
  };
}

export async function exportarTudo(aoProgredir: (texto: string) => void): Promise<{ blob: Blob; nome: string }> {
  aoProgredir('Baixando clientes e peças…');
  const [clientes, pecas, categorias] = await Promise.all([
    tudo('clientes', 'id, nome, apelido, telefone, cpf, data_nascimento, cep, endereco, numero, complemento, bairro, cidade, uf, observacoes, ativo, criado_em', 'nome'),
    tudo('pecas', 'id, codigo, descricao, categoria_id, custo, preco, preco_promocional, estoque, novidade, data_entrada, observacoes, ativo', 'codigo'),
    tudo('categorias', 'id, nome', 'nome'),
  ]);
  aoProgredir('Baixando vendas…');
  const [vendas, itens, meios] = await Promise.all([
    tudo('vendas', 'id, numero, cliente_id, data, subtotal, desconto, total, entrada, forma_pagamento, meio_id, parcelas_cartao, taxa_percentual, valor_liquido, status, origem, observacoes', 'numero'),
    tudo('venda_itens', 'id, venda_id, peca_id, descricao, quantidade, preco_unitario, custo_unitario, desconto', 'id'),
    tudo('meios_cobranca', 'id, nome', 'nome'),
  ]);
  aoProgredir('Baixando parcelas e pagamentos…');
  const [parcelas, pagamentos, recebimentos] = await Promise.all([
    tudo('parcelas', '*', 'vencimento'),
    talvez('pagamentos', 'id, cliente_id, data, valor, desconto, forma, observacoes, ativo, desfeito_em, desfeito_motivo, origem', 'data'),
    tudo('recebimentos', '*', 'data'),
  ]);

  aoProgredir('Montando a planilha…');
  const nomeCliente = new Map(clientes.map((c) => [c.id, txt(c.nome)]));
  const nomeCategoria = new Map(categorias.map((c) => [c.id, txt(c.nome)]));
  const nomeMeio = new Map(meios.map((m) => [m.id, txt(m.nome)]));
  const vendaPorId = new Map(vendas.map((v) => [v.id, v]));
  const codigoPeca = new Map(pecas.map((p) => [p.id, txt(p.codigo)]));
  const parcelaPorId = new Map(parcelas.map((p) => [p.id, p]));

  const saldoParcela = (p: Linha) => (num(p.valor) ?? 0) - (num(p.valor_pago) ?? 0) - (num(p.desconto) ?? 0);
  const abertoPorCliente = new Map<unknown, number>();
  for (const p of parcelas)
    if (p.status === 'aberta' || p.status === 'a_conferir')
      abertoPorCliente.set(p.cliente_id, (abertoPorCliente.get(p.cliente_id) ?? 0) + saldoParcela(p));

  const recPorPagamento = new Map<unknown, Linha[]>();
  for (const r of recebimentos) if (r.pagamento_id) recPorPagamento.set(r.pagamento_id, [...(recPorPagamento.get(r.pagamento_id) ?? []), r]);
  const rotuloParcela = (pid: unknown) => {
    const p = parcelaPorId.get(pid);
    if (!p) return '?';
    const v = vendaPorId.get(p.venda_id);
    return `${v ? `venda ${v.numero} ` : ''}${p.numero}/${p.total_parcelas}`;
  };

  const planilhas = [
    aba(
      'Clientes',
      [
        { titulo: 'Nome', tipo: 'texto', largura: 34 },
        { titulo: 'Apelido', tipo: 'texto' },
        { titulo: 'Telefone', tipo: 'texto' },
        { titulo: 'CPF', tipo: 'texto' },
        { titulo: 'Nascimento', tipo: 'data' },
        { titulo: 'Endereço', tipo: 'texto', largura: 30 },
        { titulo: 'Número', tipo: 'texto', largura: 8 },
        { titulo: 'Complemento', tipo: 'texto' },
        { titulo: 'Bairro', tipo: 'texto' },
        { titulo: 'Cidade', tipo: 'texto' },
        { titulo: 'UF', tipo: 'texto', largura: 5 },
        { titulo: 'CEP', tipo: 'texto', largura: 10 },
        { titulo: 'Saldo em aberto', tipo: 'moeda' },
        { titulo: 'Observações', tipo: 'texto', largura: 30 },
        { titulo: 'Ativa', tipo: 'texto', largura: 7 },
      ],
      clientes.map((c) => [
        txt(c.nome), txt(c.apelido), txt(c.telefone), txt(c.cpf), dia(c.data_nascimento), txt(c.endereco), txt(c.numero),
        txt(c.complemento), txt(c.bairro), txt(c.cidade), txt(c.uf), txt(c.cep),
        abertoPorCliente.has(c.id) ? Math.round(abertoPorCliente.get(c.id)! * 100) / 100 : null,
        txt(c.observacoes), simNao(c.ativo),
      ]),
    ),
    aba(
      'Peças',
      [
        { titulo: 'Código', tipo: 'texto' },
        { titulo: 'Descrição', tipo: 'texto', largura: 40 },
        { titulo: 'Categoria', tipo: 'texto' },
        { titulo: 'Custo', tipo: 'moeda' },
        { titulo: 'Preço', tipo: 'moeda' },
        { titulo: 'Promoção', tipo: 'moeda' },
        { titulo: 'Estoque', tipo: 'numero', largura: 9 },
        { titulo: 'Entrada', tipo: 'data' },
        { titulo: 'Novidade', tipo: 'texto', largura: 9 },
        { titulo: 'Ativa', tipo: 'texto', largura: 7 },
        { titulo: 'Observações', tipo: 'texto', largura: 30 },
      ],
      pecas.map((p) => [
        txt(p.codigo), txt(p.descricao), nomeCategoria.get(p.categoria_id) ?? '', num(p.custo), num(p.preco),
        num(p.preco_promocional), num(p.estoque), dia(p.data_entrada), simNao(p.novidade), simNao(p.ativo), txt(p.observacoes),
      ]),
    ),
    aba(
      'Vendas',
      [
        { titulo: 'Nº', tipo: 'numero', largura: 7 },
        { titulo: 'Data', tipo: 'datahora', largura: 17 },
        { titulo: 'Cliente', tipo: 'texto', largura: 30 },
        { titulo: 'Subtotal', tipo: 'moeda' },
        { titulo: 'Desconto', tipo: 'moeda' },
        { titulo: 'Total', tipo: 'moeda' },
        { titulo: 'Entrada', tipo: 'moeda' },
        { titulo: 'Forma', tipo: 'texto', largura: 18 },
        { titulo: 'Meio', tipo: 'texto' },
        { titulo: 'Parcelas cartão', tipo: 'numero' },
        { titulo: 'Taxa %', tipo: 'numero', largura: 8 },
        { titulo: 'Valor líquido', tipo: 'moeda' },
        { titulo: 'Situação', tipo: 'texto' },
        { titulo: 'Origem', tipo: 'texto', largura: 10 },
        { titulo: 'Observações', tipo: 'texto', largura: 30 },
      ],
      vendas.map((v) => [
        num(v.numero), momento(v.data), nomeCliente.get(v.cliente_id) ?? '', num(v.subtotal), num(v.desconto), num(v.total), num(v.entrada),
        FORMAS[txt(v.forma_pagamento)] ?? txt(v.forma_pagamento), nomeMeio.get(v.meio_id) ?? '', num(v.parcelas_cartao), num(v.taxa_percentual),
        num(v.valor_liquido), v.status === 'cancelada' ? 'Cancelada' : 'Concluída', txt(v.origem), txt(v.observacoes),
      ]),
    ),
    aba(
      'Itens das vendas',
      [
        { titulo: 'Venda nº', tipo: 'numero', largura: 9 },
        { titulo: 'Data', tipo: 'data' },
        { titulo: 'Código', tipo: 'texto' },
        { titulo: 'Descrição', tipo: 'texto', largura: 40 },
        { titulo: 'Qtd', tipo: 'numero', largura: 6 },
        { titulo: 'Preço unitário', tipo: 'moeda' },
        { titulo: 'Custo unitário', tipo: 'moeda' },
        { titulo: 'Desconto', tipo: 'moeda' },
        { titulo: 'Total', tipo: 'moeda' },
        { titulo: 'Venda cancelada', tipo: 'texto' },
      ],
      itens
        .map((i) => ({ i, v: vendaPorId.get(i.venda_id) }))
        .sort((a, b) => (num(a.v?.numero) ?? 0) - (num(b.v?.numero) ?? 0))
        .map(({ i, v }) => [
          num(v?.numero), dia(v?.data), codigoPeca.get(i.peca_id) ?? '', txt(i.descricao), num(i.quantidade), num(i.preco_unitario),
          num(i.custo_unitario), num(i.desconto),
          Math.round(((num(i.preco_unitario) ?? 0) * (num(i.quantidade) ?? 0) - (num(i.desconto) ?? 0)) * 100) / 100,
          v?.status === 'cancelada' ? 'sim' : '',
        ]),
    ),
    aba(
      'Parcelas',
      [
        { titulo: 'Cliente', tipo: 'texto', largura: 30 },
        { titulo: 'Venda nº', tipo: 'numero', largura: 9 },
        { titulo: 'Parcela', tipo: 'texto', largura: 8 },
        { titulo: 'Vencimento', tipo: 'data' },
        { titulo: 'Valor', tipo: 'moeda' },
        { titulo: 'Pago', tipo: 'moeda' },
        { titulo: 'Desconto', tipo: 'moeda' },
        { titulo: 'Saldo', tipo: 'moeda' },
        { titulo: 'Situação', tipo: 'texto', largura: 12 },
      ],
      parcelas.map((p) => [
        nomeCliente.get(p.cliente_id) ?? '', num(vendaPorId.get(p.venda_id)?.numero), `${p.numero}/${p.total_parcelas}`, dia(p.vencimento),
        num(p.valor), num(p.valor_pago), num(p.desconto) ?? 0, Math.round(saldoParcela(p) * 100) / 100,
        { aberta: 'Aberta', paga: 'Paga', cancelada: 'Cancelada', a_conferir: 'A conferir' }[txt(p.status)] ?? txt(p.status),
      ]),
    ),
    aba(
      'Pagamentos',
      [
        { titulo: 'Data', tipo: 'datahora', largura: 17 },
        { titulo: 'Cliente', tipo: 'texto', largura: 30 },
        { titulo: 'Valor', tipo: 'moeda' },
        { titulo: 'Desconto', tipo: 'moeda' },
        { titulo: 'Forma', tipo: 'texto', largura: 18 },
        { titulo: 'Parcelas abatidas', tipo: 'texto', largura: 30 },
        { titulo: 'Situação', tipo: 'texto', largura: 11 },
        { titulo: 'Motivo (desfeito)', tipo: 'texto', largura: 30 },
        { titulo: 'Observações', tipo: 'texto', largura: 30 },
      ],
      pagamentos.map((p) => [
        momento(p.data), nomeCliente.get(p.cliente_id) ?? '', num(p.valor), num(p.desconto), FORMAS[txt(p.forma)] ?? txt(p.forma),
        (recPorPagamento.get(p.id) ?? []).map((r) => rotuloParcela(r.parcela_id)).join(', '),
        p.ativo ? 'Válido' : 'Desfeito', txt(p.desfeito_motivo), txt(p.observacoes),
      ]),
    ),
  ];

  const { default: escrever } = await import('write-excel-file/browser');
  const blob = await escrever(planilhas as never).toBlob();
  const hoje = new Date();
  const p2 = (n: number) => String(n).padStart(2, '0');
  return { blob, nome: `mostruario-dados-${hoje.getFullYear()}-${p2(hoje.getMonth() + 1)}-${p2(hoje.getDate())}.xlsx` };
}
