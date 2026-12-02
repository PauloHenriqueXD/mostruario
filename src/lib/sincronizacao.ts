/**
 * Sincronização entre o aparelho e o Supabase.
 *
 *  - baixarDados(): traz peças, clientes, parcelas em aberto, meios, taxas e configurações.
 *  - enviarFila(): manda as vendas, assinaturas e pagamentos feitos no aparelho, em ordem.
 *  - sincronizar(): os dois, nessa ordem (primeiro envia, depois baixa o estoque atualizado).
 *
 * Roda ao abrir o app, quando a rede volta, quando o app volta para a frente
 * e depois de cada venda (o iOS não sincroniza em segundo plano).
 */
import {
  codigoCurto,
  db,
  normalizar,
  type ClienteLocal,
  type ContaLocal,
  type CreditoLocal,
  type ImportadoLocal,
  type LembreteLocal,
  type MeioLocal,
  type RecebivelLocal,
  type PagamentoLocal,
  type ParcelaLocal,
  type PecaLocal,
  type SaldoAnteriorLocal,
  type VendaLocal,
} from './local';
import { supabase, urlFoto } from './supabase';

export interface EstadoSinc {
  online: boolean;
  sincronizando: boolean;
  pendentes: number;
  comErro: number;
  ultimaSinc: string | null; // ISO
  erro: string | null;
}

let estado: EstadoSinc = {
  online: typeof navigator === 'undefined' ? true : navigator.onLine,
  sincronizando: false,
  pendentes: 0,
  comErro: 0,
  ultimaSinc: null,
  erro: null,
};
const ouvintes = new Set<() => void>();

function mudar(parcial: Partial<EstadoSinc>) {
  estado = { ...estado, ...parcial };
  ouvintes.forEach((f) => f());
}

export function lerEstadoSinc(): EstadoSinc {
  return estado;
}

export function ouvirSinc(f: () => void): () => void {
  ouvintes.add(f);
  return () => ouvintes.delete(f);
}

/**
 * Erro passageiro: sem internet, servidor fora ou sessão vencida/inválida.
 * A venda continua "aguardando envio" e é reenviada depois; não é erro de dados.
 */
export function erroDeRede(e: unknown): boolean {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return true;
  const err = e as { message?: string; code?: string; status?: number } | null;
  const msg = String(err?.message ?? e ?? '');
  if (/failed to fetch|load failed|networkerror|network request failed|fetch failed|timeout|aborted/i.test(msg)) return true;
  // Sessão: JWT vencido/inválido (PostgREST PGRST301/PGRST303, 401)
  return err?.status === 401 || /^PGRST30[0-3]$/.test(err?.code ?? '') || /jwt|wrong key type|invalid token/i.test(msg);
}

/** Parcelas das vendas a prazo feitas no aparelho e ainda não enviadas. */
function parcelasDaVenda(v: VendaLocal): ParcelaLocal[] {
  const cliente = v.cliente;
  if (!cliente) return [];
  return v.parcelas.map((p) => ({
    id: p.id,
    venda_id: v.id,
    venda_numero: v.numero,
    venda_codigo: codigoCurto(v.id),
    cliente_id: cliente.id,
    numero: p.numero,
    total_parcelas: p.total_parcelas,
    vencimento: p.vencimento,
    valor: p.valor,
    valor_pago: p.paga ? p.valor : 0,
    desconto: 0,
    status: p.paga ? 'paga' : 'aberta',
    multa_percentual: p.multa_percentual ?? 0,
    juros_mes_percentual: p.juros_mes_percentual ?? 0,
  }));
}

/** Data prevista do dinheiro do cartão: dia da venda + prazo do meio (dias corridos). */
export function dataPrevistaCartao(dataVendaISO: string, prazoDias: number): string {
  const d = new Date(dataVendaISO);
  d.setDate(d.getDate() + prazoDias);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const FORMAS_CARTAO = ['cartao_debito', 'cartao_credito', 'link'];

/** Recebível de uma venda no cartão feita no aparelho (antes de o servidor gerar o dele). */
function recebivelDaVenda(v: VendaLocal, meios: MeioLocal[]): RecebivelLocal | null {
  if (!FORMAS_CARTAO.includes(v.forma_pagamento) || !v.meio_id) return null;
  const meio = meios.find((m) => m.id === v.meio_id);
  const bruto = Math.round((v.total - (v.credito_usado ?? 0)) * 100) / 100;
  if (bruto <= 0) return null;
  const liquido = v.valor_liquido ?? bruto;
  return {
    id: v.id,
    venda_numero: v.numero,
    venda_codigo: codigoCurto(v.id),
    cliente_nome: v.cliente?.nome ?? null,
    adquirente: meio?.nome ?? v.meio_nome ?? 'Cartão',
    forma: v.forma_pagamento,
    parcelas_cartao: v.parcelas_cartao,
    bruto,
    taxa_percentual: v.taxa_percentual,
    taxa_valor: Math.round((bruto - liquido) * 100) / 100,
    liquido,
    data_venda: v.data,
    data_prevista: dataPrevistaCartao(v.data, meio?.prazo_recebimento_dias ?? 0),
    conferido_em: null,
  };
}

/** Parcelas do saldo anterior definido no aparelho e ainda não enviado. */
function parcelasDoSaldo(s: SaldoAnteriorLocal): ParcelaLocal[] {
  return s.parcelas.map((p) => ({
    id: p.id,
    venda_id: null,
    venda_numero: null,
    venda_codigo: null,
    cliente_id: s.cliente_id,
    numero: p.numero,
    total_parcelas: p.total_parcelas,
    vencimento: p.vencimento,
    valor: p.valor,
    valor_pago: 0,
    desconto: 0,
    status: 'aberta',
    origem: 'saldo_anterior',
  }));
}

/** Aplica nas parcelas locais o que um pagamento abateu. */
function aplicarPagamento(parcelas: Map<string, ParcelaLocal>, pg: PagamentoLocal) {
  for (const i of pg.itens) {
    const p = parcelas.get(i.parcela_id);
    if (!p) continue;
    const valor_pago = Math.round((p.valor_pago + i.valor) * 100) / 100;
    const desconto = Math.round((p.desconto + i.desconto) * 100) / 100;
    parcelas.set(p.id, {
      ...p,
      valor_pago,
      desconto,
      status: p.status === 'aberta' && p.valor - valor_pago - desconto <= 0.004 ? 'paga' : p.status,
    });
  }
}

interface ParcelaServidor {
  id: string;
  venda_id: string | null;
  cliente_id: string | null;
  numero: number;
  total_parcelas: number;
  vencimento: string;
  valor: number;
  valor_pago: number;
  desconto: number;
  status: ParcelaLocal['status'];
  multa_percentual: number;
  juros_mes_percentual: number;
  origem?: string | null;
  venda: { numero: number } | null;
}

interface ResumoImportado {
  cliente_id: string;
  parcelas_abertas: number;
  aberto: number;
  ultimo_vencimento: string | null;
}

/**
 * Saldos importados: total em aberto por cliente (só referência) e as
 * clientes já conferidas. Devolve null se a migração ainda não foi rodada.
 */
async function baixarImportados(): Promise<ImportadoLocal[] | null> {
  try {
    const [resumo, conferidas] = await Promise.all([
      buscarTudo<ResumoImportado>((de, ate) =>
        supabase
          .from('saldos_importados_resumo')
          .select('cliente_id, parcelas_abertas, aberto, ultimo_vencimento')
          .order('cliente_id')
          .range(de, ate),
      ),
      buscarTudo<{ id: string; saldo_conferido_em: string; saldo_conferido_valor: number | null }>((de, ate) =>
        supabase
          .from('clientes')
          .select('id, saldo_conferido_em, saldo_conferido_valor')
          .not('saldo_conferido_em', 'is', null)
          .order('id')
          .range(de, ate),
      ),
    ]);
    const mapa = new Map<string, ImportadoLocal>();
    for (const r of resumo)
      mapa.set(r.cliente_id, {
        cliente_id: r.cliente_id,
        aberto: Number(r.aberto),
        parcelas_abertas: Number(r.parcelas_abertas),
        ultimo_vencimento: r.ultimo_vencimento,
        conferido_em: null,
        conferido_valor: null,
      });
    for (const c of conferidas) {
      const atual = mapa.get(c.id) ?? { cliente_id: c.id, aberto: 0, parcelas_abertas: 0, ultimo_vencimento: null, conferido_em: null, conferido_valor: null };
      mapa.set(c.id, {
        ...atual,
        conferido_em: c.saldo_conferido_em,
        conferido_valor: c.saldo_conferido_valor == null ? null : Number(c.saldo_conferido_valor),
      });
    }
    return [...mapa.values()];
  } catch (e) {
    if (erroDeRede(e)) throw e;
    console.warn('Saldos importados não baixados (a migração já foi rodada?):', e);
    return null;
  }
}

/** Marca a cliente como conferida no resumo local. */
function marcarConferida(mapa: Map<string, ImportadoLocal>, s: SaldoAnteriorLocal) {
  const atual = mapa.get(s.cliente_id) ?? {
    cliente_id: s.cliente_id,
    aberto: 0,
    parcelas_abertas: 0,
    ultimo_vencimento: null,
    conferido_em: null,
    conferido_valor: null,
  };
  if (!atual.conferido_em) mapa.set(s.cliente_id, { ...atual, conferido_em: s.data, conferido_valor: s.valor_total });
}

/**
 * Parcelas em aberto (e as importadas "a conferir") de todas as clientes.
 * Devolve null se o banco ainda não tem a migração de pagamentos: o resto do
 * download segue normalmente.
 */
async function baixarParcelas(): Promise<ParcelaLocal[] | null> {
  try {
    const linhas = await buscarTudo<ParcelaServidor>((de, ate) =>
      supabase
        .from('parcelas')
        .select(
          'id, venda_id, cliente_id, numero, total_parcelas, vencimento, valor, valor_pago, desconto, status, multa_percentual, juros_mes_percentual, origem, venda:vendas(numero)',
        )
        .in('status', ['aberta', 'a_conferir'])
        .not('cliente_id', 'is', null)
        .order('id')
        .range(de, ate)
        .then((r) => ({ data: r.data as unknown as ParcelaServidor[] | null, error: r.error })),
    );
    return linhas.map((p) => ({
      id: p.id,
      venda_id: p.venda_id,
      venda_numero: p.venda?.numero ?? null,
      venda_codigo: null,
      cliente_id: p.cliente_id as string,
      numero: p.numero,
      total_parcelas: p.total_parcelas,
      vencimento: p.vencimento,
      valor: Number(p.valor),
      valor_pago: Number(p.valor_pago),
      desconto: Number(p.desconto),
      status: p.status,
      multa_percentual: Number(p.multa_percentual ?? 0),
      juros_mes_percentual: Number(p.juros_mes_percentual ?? 0),
      ...(p.origem === 'renegociacao' ? { origem: 'renegociacao' as const } : {}),
    }));
  } catch (e) {
    if (erroDeRede(e)) throw e;
    console.warn('Parcelas não baixadas (a migração de pagamentos já foi rodada?):', e);
    return null;
  }
}

/** Erro de "tabela/coluna ainda não existe" (migração mais recente não rodada): o resto segue. */
async function opcional<T>(nome: string, f: () => Promise<T>): Promise<T | null> {
  try {
    return await f();
  } catch (e) {
    if (erroDeRede(e)) throw e;
    console.warn(`${nome} não baixado (a migração já foi rodada?):`, e);
    return null;
  }
}

/** Lembretes de cobrança dos últimos 60 dias. */
function baixarLembretes(): Promise<LembreteLocal[] | null> {
  return opcional('Lembretes', async () => {
    const desde = new Date(Date.now() - 60 * 86_400_000).toISOString();
    const linhas = await buscarTudo<Omit<LembreteLocal, 'situacao'>>((de, ate) =>
      supabase
        .from('lembretes')
        .select('id, cliente_id, tipo, parcelas, valor, enviado_em')
        .eq('ativo', true)
        .gte('enviado_em', desde)
        .order('id')
        .range(de, ate),
    );
    return linhas.map((l) => ({ ...l, valor: Number(l.valor), parcelas: l.parcelas ?? [], situacao: 'enviada' as const }));
  });
}

interface RecebivelServidor {
  id: string;
  adquirente: string;
  bruto: number;
  taxa_percentual: number | null;
  taxa_valor: number;
  liquido: number;
  data_prevista: string;
  conferido_em: string | null;
  venda: { numero: number; data: string; forma_pagamento: string; parcelas_cartao: number | null; cliente: { nome: string } | null } | null;
}

/** Recebíveis do cartão: os que faltam conferir e os conferidos nos últimos 30 dias. */
function baixarRecebiveis(): Promise<RecebivelLocal[] | null> {
  return opcional('Recebíveis do cartão', async () => {
    const desde = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const linhas = await buscarTudo<RecebivelServidor>((de, ate) =>
      supabase
        .from('recebiveis_cartao')
        .select(
          'id, adquirente, bruto, taxa_percentual, taxa_valor, liquido, data_prevista, conferido_em, venda:vendas(numero, data, forma_pagamento, parcelas_cartao, cliente:clientes(nome))',
        )
        .eq('ativo', true)
        .or(`conferido_em.is.null,conferido_em.gte.${desde}`)
        .order('id')
        .range(de, ate)
        .then((r) => ({ data: r.data as unknown as RecebivelServidor[] | null, error: r.error })),
    );
    return linhas.map((r) => ({
      id: r.id,
      venda_numero: r.venda?.numero ?? null,
      venda_codigo: null,
      cliente_nome: r.venda?.cliente?.nome ?? null,
      adquirente: r.adquirente,
      forma: r.venda?.forma_pagamento ?? '',
      parcelas_cartao: r.venda?.parcelas_cartao ?? null,
      bruto: Number(r.bruto),
      taxa_percentual: r.taxa_percentual == null ? null : Number(r.taxa_percentual),
      taxa_valor: Number(r.taxa_valor),
      liquido: Number(r.liquido),
      data_venda: r.venda?.data ?? r.data_prevista,
      data_prevista: r.data_prevista,
      conferido_em: r.conferido_em,
    }));
  });
}

interface ContaServidor {
  id: string;
  descricao: string;
  fornecedor_id: string | null;
  numero: number;
  total_parcelas: number;
  vencimento: string;
  valor: number;
  valor_pago: number;
  fornecedor: { nome: string } | null;
}

/** Contas a pagar em aberto (para o resumo do dia funcionar offline). */
function baixarContas(): Promise<ContaLocal[] | null> {
  return opcional('Contas a pagar', async () => {
    const linhas = await buscarTudo<ContaServidor>((de, ate) =>
      supabase
        .from('contas_pagar')
        .select('id, descricao, fornecedor_id, numero, total_parcelas, vencimento, valor, valor_pago, fornecedor:fornecedores(nome)')
        .eq('status', 'aberta')
        .eq('ativo', true)
        .order('id')
        .range(de, ate)
        .then((r) => ({ data: r.data as unknown as ContaServidor[] | null, error: r.error })),
    );
    return linhas.map((c) => ({
      id: c.id,
      descricao: c.descricao,
      fornecedor_id: c.fornecedor_id,
      fornecedor_nome: c.fornecedor?.nome ?? null,
      numero: c.numero,
      total_parcelas: c.total_parcelas,
      vencimento: c.vencimento,
      valor: Number(c.valor),
      valor_pago: Number(c.valor_pago),
    }));
  });
}

/** Crédito das clientes. */
function baixarCreditos(): Promise<CreditoLocal[] | null> {
  return opcional('Crédito das clientes', async () => {
    const linhas = await buscarTudo<{ cliente_id: string; saldo: number }>((de, ate) =>
      supabase.from('creditos_saldo').select('cliente_id, saldo').order('cliente_id').range(de, ate),
    );
    return linhas.map((c) => ({ cliente_id: c.cliente_id, saldo: Number(c.saldo) }));
  });
}

async function atualizarContagem() {
  const fila = await db.fila.toArray();
  mudar({ pendentes: fila.length, comErro: fila.filter((f) => f.erro).length });
}

// ---------------------------------------------------------------------
// Download
// ---------------------------------------------------------------------
const PAGINA = 1000;

async function buscarTudo<T>(consulta: (de: number, ate: number) => PromiseLike<{ data: T[] | null; error: unknown }>) {
  const linhas: T[] = [];
  for (let de = 0; ; de += PAGINA) {
    const { data, error } = await consulta(de, de + PAGINA - 1);
    if (error) throw error;
    linhas.push(...(data ?? []));
    if (!data || data.length < PAGINA) break;
  }
  return linhas;
}

interface PecaServidor {
  id: string;
  codigo: string;
  descricao: string;
  preco: number;
  preco_promocional: number | null;
  custo: number;
  estoque: number;
  categoria_id: string | null;
  novidade: boolean;
  data_entrada: string;
  categoria: { nome: string } | null;
  fotos_peca: { caminho_mini: string; principal: boolean; ordem: number }[];
}

export async function baixarDados(): Promise<void> {
  const [pecas, clientes, meios, taxas, config, parcelas, importados, lembretes, recebiveis, contas, creditos] = await Promise.all([
    buscarTudo<PecaServidor>((de, ate) =>
      supabase
        .from('pecas')
        .select(
          'id, codigo, descricao, preco, preco_promocional, custo, estoque, categoria_id, novidade, data_entrada, categoria:categorias(nome), fotos_peca(caminho_mini, principal, ordem)',
        )
        .eq('ativo', true)
        .order('id')
        .range(de, ate)
        .then((r) => ({ data: r.data as unknown as PecaServidor[] | null, error: r.error })),
    ),
    buscarTudo<Omit<ClienteLocal, 'busca'>>((de, ate) =>
      supabase
        .from('clientes')
        .select('id, nome, apelido, telefone, cpf, endereco, numero, bairro, cidade, uf')
        .eq('ativo', true)
        .order('id')
        .range(de, ate),
    ),
    supabase.from('meios_cobranca').select('id, nome, tipo, prazo_recebimento_dias').eq('ativo', true),
    supabase.from('taxas_cartao').select('id, meio_id, bandeira, modalidade, parcelas, taxa_percentual'),
    supabase.from('configuracoes').select('*').eq('id', 1).maybeSingle(),
    baixarParcelas(),
    baixarImportados(),
    baixarLembretes(),
    baixarRecebiveis(),
    baixarContas(),
    baixarCreditos(),
  ]);
  if (meios.error) throw meios.error;
  if (taxas.error) throw taxas.error;
  if (config.error) throw config.error;

  // Vendas ainda não enviadas continuam descontando o estoque local.
  const naoEnviadas = await db.vendas.where('situacao').anyOf('pendente', 'erro').toArray();
  const reservado = new Map<string, number>();
  for (const v of naoEnviadas)
    for (const i of v.itens) if (i.peca_id) reservado.set(i.peca_id, (reservado.get(i.peca_id) ?? 0) + i.quantidade);

  const pecasLocais: PecaLocal[] = pecas.map((p) => {
    const fotos = [...p.fotos_peca].sort((a, b) => Number(b.principal) - Number(a.principal) || a.ordem - b.ordem);
    return {
      id: p.id,
      codigo: p.codigo,
      descricao: p.descricao,
      preco: Number(p.preco),
      preco_promocional: p.preco_promocional == null ? null : Number(p.preco_promocional),
      custo: Number(p.custo),
      estoque: p.estoque - (reservado.get(p.id) ?? 0),
      categoria: p.categoria?.nome ?? null,
      categoria_id: p.categoria_id,
      novidade: p.novidade,
      data_entrada: p.data_entrada,
      foto_mini: fotos[0]?.caminho_mini ?? null,
      busca: normalizar(`${p.codigo} ${p.descricao}`),
    };
  });

  const novasLocais = await db.clientes.filter((c) => !!c.nova).toArray();
  const clientesLocais: ClienteLocal[] = [
    ...clientes.map((c) => ({ ...c, busca: normalizar(`${c.nome} ${c.apelido ?? ''} ${c.telefone ?? ''}`) })),
    ...novasLocais.filter((n) => !clientes.some((c) => c.id === n.id)),
  ];

  // Parcelas: as do servidor + as de vendas ainda não enviadas, menos o que
  // os pagamentos ainda não enviados já abateram.
  const saldosPendentes = await db.saldos.where('situacao').anyOf('pendente', 'erro').toArray();
  let parcelasLocais: ParcelaLocal[] | null = null;
  if (parcelas) {
    const mapa = new Map(parcelas.map((p) => [p.id, p.venda_id || p.origem ? p : { ...p, origem: 'saldo_anterior' as const }]));
    for (const v of naoEnviadas) for (const p of parcelasDaVenda(v)) if (!mapa.has(p.id)) mapa.set(p.id, p);
    for (const s of saldosPendentes) for (const p of parcelasDoSaldo(s)) if (!mapa.has(p.id)) mapa.set(p.id, p);
    const pgPendentes = await db.pagamentos.where('situacao').anyOf('pendente', 'erro').toArray();
    for (const pg of pgPendentes) aplicarPagamento(mapa, pg);
    parcelasLocais = [...mapa.values()];
  }

  let importadosLocal: ImportadoLocal[] | null = null;
  if (importados) {
    const mapa = new Map(importados.map((l) => [l.cliente_id, l]));
    for (const s of saldosPendentes) marcarConferida(mapa, s);
    importadosLocal = [...mapa.values()];
  }

  // Lembretes: os do servidor + os enviados do aparelho e ainda na fila.
  let lembretesLocais: LembreteLocal[] | null = null;
  if (lembretes) {
    const pend = await db.lembretes.where('situacao').anyOf('pendente', 'erro').toArray();
    const mapa = new Map(lembretes.map((l) => [l.id, l]));
    for (const l of pend) mapa.set(l.id, l);
    lembretesLocais = [...mapa.values()];
  }

  // Recebíveis: os do servidor + os das vendas no cartão ainda não enviadas,
  // com as conferências ainda na fila por cima.
  let recebiveisLocais: RecebivelLocal[] | null = null;
  if (recebiveis) {
    const mapa = new Map(recebiveis.map((r) => [r.id, r]));
    for (const v of naoEnviadas) {
      const r = recebivelDaVenda(v, meios.data ?? []);
      if (r && !mapa.has(r.id)) mapa.set(r.id, r);
    }
    for (const f of await db.fila.where('ref').anyOf([...mapa.keys()]).toArray())
      if (f.tipo === 'conferido' && mapa.has(f.ref)) mapa.set(f.ref, { ...mapa.get(f.ref)!, conferido_em: f.dados?.conferido_em ?? null });
    recebiveisLocais = [...mapa.values()];
  }

  // Crédito: o do servidor menos o usado em vendas ainda não enviadas.
  let creditosLocais: CreditoLocal[] | null = null;
  if (creditos) {
    const mapa = new Map(creditos.map((c) => [c.cliente_id, c.saldo]));
    for (const v of naoEnviadas)
      if (v.cliente && v.credito_usado) mapa.set(v.cliente.id, Math.round(((mapa.get(v.cliente.id) ?? 0) - v.credito_usado) * 100) / 100);
    creditosLocais = [...mapa.entries()].filter(([, saldo]) => Math.abs(saldo) > 0.004).map(([cliente_id, saldo]) => ({ cliente_id, saldo }));
  }

  await db.transaction(
    'rw',
    [db.pecas, db.clientes, db.meios, db.taxas, db.config, db.meta, db.parcelas, db.importados, db.lembretes, db.recebiveis, db.contas, db.creditos],
    async () => {
    if (creditosLocais) {
      await db.creditos.clear();
      await db.creditos.bulkPut(creditosLocais);
    }
    if (lembretesLocais) {
      await db.lembretes.clear();
      await db.lembretes.bulkPut(lembretesLocais);
    }
    if (recebiveisLocais) {
      await db.recebiveis.clear();
      await db.recebiveis.bulkPut(recebiveisLocais);
    }
    if (contas) {
      await db.contas.clear();
      await db.contas.bulkPut(contas);
    }
    if (parcelasLocais) {
      await db.parcelas.clear();
      await db.parcelas.bulkPut(parcelasLocais);
    }
    if (importadosLocal) {
      await db.importados.clear();
      await db.importados.bulkPut(importadosLocal);
    }
    await db.pecas.clear();
    await db.pecas.bulkPut(pecasLocais);
    await db.clientes.clear();
    await db.clientes.bulkPut(clientesLocais);
    await db.meios.clear();
    await db.meios.bulkPut(meios.data ?? []);
    await db.taxas.clear();
    await db.taxas.bulkPut((taxas.data ?? []).map((t) => ({ ...t, taxa_percentual: Number(t.taxa_percentual) })));
    if (config.data) {
      const c = config.data;
      await db.config.put({
        id: 1,
        nome_loja: c.nome_loja,
        telefone: c.telefone,
        instagram: c.instagram,
        politica_troca: c.politica_troca,
        cuidados: c.cuidados ?? null,
        multa_percentual: Number(c.multa_percentual),
        juros_mes_percentual: Number(c.juros_mes_percentual),
        nome_vendedora: c.nome_vendedora ?? null,
        documento: c.documento ?? null,
        cidade: c.cidade ?? null,
        whatsapp_venda: c.whatsapp_venda ?? null,
        aplicar_encargos: !!c.aplicar_encargos,
        max_parcelas_cartao: Number(c.max_parcelas_cartao ?? 4),
        max_parcelas_crediario: Number(c.max_parcelas_crediario ?? 6),
        desconto_avista_percentual: Number(c.desconto_avista_percentual ?? 0),
        lembrete_dias_antes: Number(c.lembrete_dias_antes ?? 3),
        atraso_repetir_dias: Number(c.atraso_repetir_dias ?? 5),
        condicoes_pagamento: c.condicoes_pagamento ?? null,
        chave_pix: c.chave_pix ?? null,
        mensagem_lembrete: c.mensagem_lembrete ?? null,
        mensagem_atraso: c.mensagem_atraso ?? null,
        mensagem_sumida: c.mensagem_sumida ?? null,
      });
    }
    await db.meta.put({ chave: 'ultimo_download', valor: new Date().toISOString() });
    },
  );
}

/**
 * Guarda no aparelho as miniaturas das peças com estoque (o service worker
 * as coloca no cache "fotos-pecas"), para a busca da venda ter foto offline.
 */
async function preCarregarFotos(): Promise<void> {
  if (!('caches' in window) || !navigator.serviceWorker?.controller) return;
  const cache = await caches.open('fotos-pecas');
  const pecas = await db.pecas.filter((p) => p.estoque > 0 && !!p.foto_mini).toArray();
  const faltando: string[] = [];
  for (const p of pecas) {
    const url = urlFoto(p.foto_mini!);
    if (!(await cache.match(url))) faltando.push(url);
  }
  for (let k = 0; k < faltando.length; k += 6) {
    if (!navigator.onLine) return;
    await Promise.all(faltando.slice(k, k + 6).map((u) => fetch(u, { mode: 'no-cors' }).catch(() => undefined)));
  }
}

// ---------------------------------------------------------------------
// Envio
// ---------------------------------------------------------------------
export function payloadVenda(v: VendaLocal) {
  return {
    id: v.id,
    data: v.data,
    cliente_id: v.cliente?.id ?? null,
    cliente_novo:
      v.cliente && v.cliente_novo
        ? { id: v.cliente.id, nome: v.cliente.nome, telefone: v.cliente.telefone, cpf: v.cliente.cpf }
        : null,
    subtotal: v.subtotal,
    desconto: v.desconto,
    total: v.total,
    entrada: v.entrada,
    forma_pagamento: v.forma_pagamento,
    meio_id: v.meio_id,
    bandeira: v.bandeira,
    parcelas_cartao: v.parcelas_cartao,
    taxa_percentual: v.taxa_percentual,
    valor_liquido: v.valor_liquido,
    observacoes: v.observacoes,
    // Só vai quando há crédito usado: o servidor antigo ignora o campo.
    ...(v.credito_usado ? { credito_usado: v.credito_usado } : {}),
    itens: v.itens.map((i) => ({
      id: i.id,
      peca_id: i.peca_id,
      descricao: `${i.codigo} ${i.descricao}`.trim(),
      quantidade: i.quantidade,
      preco_unitario: i.preco_unitario,
      custo_unitario: i.custo_unitario,
      desconto: i.desconto,
    })),
    parcelas: v.parcelas,
  };
}

class ErroRede extends Error {}

function payloadPagamento(p: PagamentoLocal) {
  return {
    id: p.id,
    cliente_id: p.cliente.id,
    data: p.data,
    valor: p.valor,
    desconto: p.desconto,
    multa: p.multa ?? 0,
    juros: p.juros ?? 0,
    encargos_dispensados: p.encargos_dispensados ?? 0,
    forma: p.forma,
    observacoes: p.observacoes,
    origem: 'celular',
    itens: p.itens.map((i) => ({
      id: i.id,
      parcela_id: i.parcela_id,
      valor: i.valor,
      desconto: i.desconto,
      multa: i.multa ?? 0,
      juros: i.juros ?? 0,
      dias_atraso: i.dias_atraso ?? 0,
    })),
  };
}

async function enviarLembrete(l: LembreteLocal) {
  const { error } = await supabase
    .from('lembretes')
    .upsert(
      { id: l.id, cliente_id: l.cliente_id, tipo: l.tipo, parcelas: l.parcelas, valor: l.valor, enviado_em: l.enviado_em },
      { onConflict: 'id', ignoreDuplicates: true },
    );
  if (error) throw erroDeRede(error) ? new ErroRede(error.message) : error;
  await db.lembretes.update(l.id, { situacao: 'enviada' });
}

async function enviarConferido(id: string, conferido_em: string | null) {
  const { data, error } = await supabase
    .from('recebiveis_cartao')
    .update({ conferido_em })
    .eq('id', id)
    .select('id');
  if (error) throw erroDeRede(error) ? new ErroRede(error.message) : error;
  if (!data?.length) throw new Error('Recebível não encontrado no servidor (a venda já foi enviada?).');
}

async function enviarPagamento(p: PagamentoLocal) {
  const { data, error } = await supabase.rpc('registrar_pagamento', { p: payloadPagamento(p) });
  if (error) throw erroDeRede(error) ? new ErroRede(error.message) : error;
  const r = data as { avisos: string[] };
  await db.pagamentos.update(p.id, { situacao: 'enviada', avisos: r.avisos ?? [], erro: null });
}

function payloadSaldo(s: SaldoAnteriorLocal) {
  return {
    id: s.id,
    cliente_id: s.cliente_id,
    data: s.data,
    valor_total: s.valor_total,
    observacoes: s.observacoes,
    parcelas: s.parcelas,
  };
}

async function enviarSaldo(s: SaldoAnteriorLocal) {
  const { data, error } = await supabase.rpc('definir_saldo_anterior', { p: payloadSaldo(s) });
  if (error) throw erroDeRede(error) ? new ErroRede(error.message) : error;
  const r = data as { avisos: string[] };
  await db.saldos.update(s.id, { situacao: 'enviada', avisos: r.avisos ?? [], erro: null });
}

async function enviarVenda(v: VendaLocal) {
  const { data, error } = await supabase.rpc('registrar_venda', { p: payloadVenda(v) });
  if (error) throw erroDeRede(error) ? new ErroRede(error.message) : error;
  const r = data as { numero: number; avisos: string[] };
  await db.vendas.update(v.id, { numero: r.numero, situacao: 'enviada', avisos: r.avisos ?? [], erro: null });
  if (v.cliente_novo && v.cliente) await db.clientes.update(v.cliente.id, { nova: false });
}

async function enviarAssinatura(v: VendaLocal) {
  if (!v.assinatura) return;
  const { error } = await supabase
    .from('assinaturas')
    .upsert({ id: v.id, venda_id: v.id, imagem: v.assinatura, ativo: true }, { onConflict: 'id' });
  if (error) throw erroDeRede(error) ? new ErroRede(error.message) : error;
}

/** Envia a fila em ordem. Para no primeiro erro de rede; erro de dados fica marcado e segue. */
export async function enviarFila(): Promise<void> {
  const itens = await db.fila.orderBy('id').toArray();
  const falhou = new Set<string>();
  for (const item of itens) {
    if (falhou.has(item.ref)) continue; // assinatura espera a venda dela
    const registro =
      item.tipo === 'conferido'
        ? item
        : item.tipo === 'lembrete'
          ? await db.lembretes.get(item.ref)
          : item.tipo === 'pagamento'
            ? await db.pagamentos.get(item.ref)
            : item.tipo === 'saldo'
              ? await db.saldos.get(item.ref)
              : await db.vendas.get(item.ref);
    if (!registro) {
      await db.fila.delete(item.id!);
      continue;
    }
    try {
      if (item.tipo === 'conferido') await enviarConferido(item.ref, item.dados?.conferido_em ?? null);
      else if (item.tipo === 'lembrete') await enviarLembrete(registro as LembreteLocal);
      else if (item.tipo === 'pagamento') await enviarPagamento(registro as PagamentoLocal);
      else if (item.tipo === 'saldo') await enviarSaldo(registro as SaldoAnteriorLocal);
      else if (item.tipo === 'venda') await enviarVenda(registro as VendaLocal);
      else await enviarAssinatura(registro as VendaLocal);
      await db.fila.delete(item.id!);
    } catch (e) {
      if (e instanceof ErroRede || erroDeRede(e)) throw e;
      falhou.add(item.ref);
      // Função ainda não existe no banco (migração não rodada): continua aguardando, sem marcar erro.
      // Tabela ainda não existe (migração mais recente não rodada): também só aguarda.
      if (['PGRST202', 'PGRST205', '42P01'].includes((e as { code?: string })?.code ?? '')) continue;
      const msg = String((e as { message?: string })?.message ?? e);
      await db.fila.update(item.id!, { tentativas: item.tentativas + 1, erro: msg });
      if (item.tipo === 'venda') await db.vendas.update(item.ref, { situacao: 'erro', erro: msg });
      if (item.tipo === 'pagamento') await db.pagamentos.update(item.ref, { situacao: 'erro', erro: msg });
      if (item.tipo === 'saldo') await db.saldos.update(item.ref, { situacao: 'erro', erro: msg });
      if (item.tipo === 'lembrete') await db.lembretes.update(item.ref, { situacao: 'erro' });
    }
  }
}

let emAndamento: Promise<void> | null = null;

/** Envia o que está pendente e baixa os dados atualizados. Nunca lança erro. */
export function sincronizar(): Promise<void> {
  if (emAndamento) return emAndamento;
  emAndamento = (async () => {
    await atualizarContagem();
    if (!navigator.onLine) {
      mudar({ online: false });
      return;
    }
    mudar({ sincronizando: true, erro: null });
    try {
      // Garante token válido (renova se expirou enquanto estava sem rede).
      const { data } = await supabase.auth.getSession();
      if (!data.session) throw new ErroRede('Sem sessão ativa no servidor.');
      await enviarFila();
      await baixarDados();
      mudar({ ultimaSinc: new Date().toISOString(), online: true });
      void preCarregarFotos().catch(() => undefined);
    } catch (e) {
      const msg = String((e as { message?: string })?.message ?? e);
      mudar({ erro: erroDeRede(e) || e instanceof ErroRede ? null : msg });
    } finally {
      await atualizarContagem();
      mudar({ sincronizando: false });
      emAndamento = null;
    }
  })();
  return emAndamento;
}

/** Liga a sincronização automática. Devolve a função para desligar. */
export function iniciarSincronizacao(): () => void {
  const aoVoltarRede = () => {
    mudar({ online: true });
    void sincronizar();
  };
  const aoPerderRede = () => mudar({ online: false });
  const aoVoltarTela = () => {
    if (document.visibilityState === 'visible') void sincronizar();
  };
  window.addEventListener('online', aoVoltarRede);
  window.addEventListener('offline', aoPerderRede);
  document.addEventListener('visibilitychange', aoVoltarTela);
  const relogio = window.setInterval(() => {
    if (navigator.onLine && estado.pendentes > 0) void sincronizar();
  }, 60_000);
  void db.meta.get('ultimo_download').then((m) => m && mudar({ ultimaSinc: m.valor }));
  void sincronizar();
  return () => {
    window.removeEventListener('online', aoVoltarRede);
    window.removeEventListener('offline', aoPerderRede);
    document.removeEventListener('visibilitychange', aoVoltarTela);
    window.clearInterval(relogio);
  };
}

/**
 * "Editar venda" (só com internet): o servidor cancela a original e
 * grava esta numa transação só (refazer_venda). Se der erro, nada muda e o
 * rascunho continua na tela.
 */
export async function salvarVendaRefeita(v: VendaLocal, original: { id: string; numero: number | null }, motivo: string): Promise<void> {
  if (!navigator.onLine) throw new Error('Editar venda precisa de internet.');
  const { data, error } = await supabase.rpc('refazer_venda', { p_original: original.id, p_motivo: motivo, p: payloadVenda(v) });
  if (error) throw new Error(error.message);
  const r = data as { numero: number; avisos: string[] };
  const agora = new Date().toISOString();
  await db.transaction('rw', [db.vendas], async () => {
    await db.vendas.put({
      ...v,
      numero: r.numero,
      situacao: 'enviada',
      avisos: r.avisos ?? [],
      erro: null,
      substitui: original,
      refazer: null,
    });
    const antiga = await db.vendas.get(original.id);
    if (antiga)
      await db.vendas.update(original.id, {
        cancelada: { em: agora, motivo: `Editada: ${motivo}` },
        substituida_por: { id: v.id, numero: r.numero },
      });
  });
  void sincronizar();
}

/** Grava a venda no aparelho, baixa o estoque local e põe na fila. */
export async function salvarVendaLocal(v: VendaLocal, clienteNovo: ClienteLocal | null): Promise<void> {
  await db.transaction('rw', [db.vendas, db.fila, db.pecas, db.clientes, db.parcelas, db.recebiveis, db.meios, db.creditos], async () => {
    if (v.cliente && v.credito_usado) {
      const c = await db.creditos.get(v.cliente.id);
      await db.creditos.put({ cliente_id: v.cliente.id, saldo: Math.round(((c?.saldo ?? 0) - v.credito_usado) * 100) / 100 });
    }
    await db.vendas.add(v);
    const rec = recebivelDaVenda(v, await db.meios.toArray());
    if (rec) await db.recebiveis.put(rec);
    if (clienteNovo) await db.clientes.put(clienteNovo);
    await db.parcelas.bulkPut(parcelasDaVenda(v));
    for (const i of v.itens) {
      if (!i.peca_id) continue;
      const p = await db.pecas.get(i.peca_id);
      if (p) await db.pecas.update(p.id, { estoque: p.estoque - i.quantidade });
    }
    await db.fila.add({ tipo: 'venda', ref: v.id, criado_em: new Date().toISOString(), tentativas: 0, erro: null });
  });
  await atualizarContagem();
  void sincronizar();
}

export async function salvarAssinatura(vendaId: string, imagem: string): Promise<void> {
  await db.transaction('rw', [db.vendas, db.fila], async () => {
    await db.vendas.update(vendaId, { assinatura: imagem });
    await db.fila.add({ tipo: 'assinatura', ref: vendaId, criado_em: new Date().toISOString(), tentativas: 0, erro: null });
  });
  await atualizarContagem();
  void sincronizar();
}

/** Grava o pagamento no aparelho, abate as parcelas locais e põe na fila. */
export async function salvarPagamentoLocal(p: PagamentoLocal): Promise<void> {
  await db.transaction('rw', [db.pagamentos, db.parcelas, db.fila], async () => {
    await db.pagamentos.add(p);
    const atuais = await db.parcelas.bulkGet(p.itens.map((i) => i.parcela_id));
    const mapa = new Map(atuais.filter((x): x is ParcelaLocal => !!x).map((x) => [x.id, x]));
    aplicarPagamento(mapa, p);
    await db.parcelas.bulkPut([...mapa.values()]);
    await db.fila.add({ tipo: 'pagamento', ref: p.id, criado_em: new Date().toISOString(), tentativas: 0, erro: null });
  });
  await atualizarContagem();
  void sincronizar();
}

/**
 * Grava a conferência do saldo anterior no aparelho: cria as parcelas locais
 * (que já entram no Receber), marca a cliente como conferida e põe na fila.
 */
export async function salvarSaldoLocal(s: SaldoAnteriorLocal): Promise<void> {
  await db.transaction('rw', [db.saldos, db.parcelas, db.importados, db.fila], async () => {
    const atual = await db.importados.get(s.cliente_id);
    if (atual?.conferido_em) throw new Error('Esta cliente já foi conferida.');
    await db.saldos.add(s);
    await db.parcelas.bulkPut(parcelasDoSaldo(s));
    const mapa = new Map(atual ? [[s.cliente_id, atual]] : []);
    marcarConferida(mapa, s);
    await db.importados.put(mapa.get(s.cliente_id)!);
    await db.fila.add({ tipo: 'saldo', ref: s.id, criado_em: new Date().toISOString(), tentativas: 0, erro: null });
  });
  await atualizarContagem();
  void sincronizar();
}

/** Registra no aparelho o lembrete enviado pelo WhatsApp e põe na fila. */
export async function salvarLembreteLocal(l: LembreteLocal): Promise<void> {
  await db.transaction('rw', [db.lembretes, db.fila], async () => {
    await db.lembretes.put(l);
    await db.fila.add({ tipo: 'lembrete', ref: l.id, criado_em: new Date().toISOString(), tentativas: 0, erro: null });
  });
  await atualizarContagem();
  void sincronizar();
}

/** Marca (ou desmarca) recebíveis do cartão como conferidos na conta. */
export async function conferirRecebiveis(ids: string[], conferido: boolean): Promise<void> {
  const conferido_em = conferido ? new Date().toISOString() : null;
  await db.transaction('rw', [db.recebiveis, db.fila], async () => {
    for (const id of ids) {
      await db.recebiveis.update(id, { conferido_em });
      // Só o último estado importa: tira da fila a marcação anterior ainda não enviada.
      const antigos = await db.fila.where('ref').equals(id).filter((f) => f.tipo === 'conferido').toArray();
      await db.fila.bulkDelete(antigos.map((f) => f.id!));
      await db.fila.add({ tipo: 'conferido', ref: id, criado_em: new Date().toISOString(), tentativas: 0, erro: null, dados: { conferido_em } });
    }
  });
  await atualizarContagem();
  void sincronizar();
}
