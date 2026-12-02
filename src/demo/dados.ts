/**
 * Dados fictícios da demo, gerados no primeiro acesso (e no "Restaurar dados
 * de exemplo"). Nomes, telefones e endereços são inventados; os telefones
 * começam com "00", que não existe, então nenhum link de WhatsApp chega a
 * alguém de verdade.
 *
 * As vendas e os pagamentos passam pelas MESMAS funções do backend
 * (registrar_venda, registrar_pagamento, cancelar_venda, pagar_conta), então
 * estoque, parcelas, recebíveis do cartão e crédito ficam coerentes.
 * As datas são relativas ao dia de hoje.
 */
import type { PGlite, Transaction } from '@electric-sql/pglite';

type Tx = Pick<Transaction, 'query' | 'exec'>;

function prng(semente: number) {
  let a = semente;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const r = prng(20260101);
const sortear = <T,>(lista: T[]): T => lista[Math.floor(r() * lista.length)];
const entre = (a: number, b: number) => a + Math.floor(r() * (b - a + 1));
const arred = (n: number) => Math.round(n * 100) / 100;
const uuid = () => crypto.randomUUID();

const DIA = 86_400_000;
function diaISO(d: Date) {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function diasAtras(n: number, hora = 12): Date {
  const d = new Date(Date.now() - n * DIA);
  d.setHours(hora, entre(0, 59), 0, 0);
  return d;
}
function somarMeses(iso: string, meses: number): string {
  const [a, m, d] = iso.split('-').map(Number);
  const alvo = new Date(Date.UTC(a, m - 1 + meses, 1));
  const ultimo = new Date(Date.UTC(alvo.getUTCFullYear(), alvo.getUTCMonth() + 1, 0)).getUTCDate();
  alvo.setUTCDate(Math.min(d, ultimo));
  return alvo.toISOString().slice(0, 10);
}

const CATEGORIAS: { nome: string; tipo: string; prefixo: string; itens: string[] }[] = [
  { nome: 'Brincos', tipo: 'brinco', prefixo: 'BRI', itens: ['Argola lisa', 'Argola cravejada', 'Gota de cristal', 'Ear cuff trançado', 'Ponto de luz', 'Brinco folha', 'Argola dupla', 'Brinco estrela'] },
  { nome: 'Colares', tipo: 'colar', prefixo: 'COL', itens: ['Colar ponto de luz', 'Choker veneziana', 'Colar coração vazado', 'Gargantilha de elos', 'Colar medalha', 'Colar gota'] },
  { nome: 'Pulseiras', tipo: 'pulseira', prefixo: 'PUL', itens: ['Pulseira riviera', 'Bracelete liso', 'Pulseira de elos', 'Pulseira bolinhas', 'Pulseira berloques'] },
  { nome: 'Anéis', tipo: 'anel', prefixo: 'ANE', itens: ['Anel solitário', 'Anel aparador', 'Anel infinito', 'Anel trançado', 'Anel meia aliança'] },
  { nome: 'Tornozeleiras', tipo: 'tornozeleira', prefixo: 'TOR', itens: ['Tornozeleira bolinhas', 'Tornozeleira estrelas', 'Tornozeleira coração'] },
  { nome: 'Conjuntos', tipo: 'conjunto', prefixo: 'CJT', itens: ['Conjunto ponto de luz', 'Conjunto gota', 'Conjunto coração'] },
];

const NOMES = ['Ana', 'Beatriz', 'Camila', 'Daniela', 'Eduarda', 'Fernanda', 'Gabriela', 'Helena', 'Isabela', 'Júlia', 'Larissa', 'Mariana', 'Natália', 'Olívia', 'Patrícia', 'Renata', 'Sabrina', 'Tatiane', 'Vanessa', 'Yasmin', 'Aline', 'Bruna', 'Carla', 'Débora', 'Elaine', 'Flávia', 'Giovana', 'Ingrid', 'Jéssica', 'Karina', 'Letícia', 'Mirela', 'Priscila', 'Rafaela', 'Simone', 'Viviane'];
const SOBRENOMES = ['Amaral', 'Bastos', 'Campelo', 'Dantas', 'Esteves', 'Fontoura', 'Guedes', 'Hollanda', 'Ilhéus', 'Junqueira', 'Lacerda', 'Meirelles', 'Novaes', 'Pacheco', 'Quintela', 'Rezende', 'Siqueira', 'Toledo', 'Valadares', 'Werneck'];
const RUAS = ['Rua das Acácias', 'Rua dos Ipês', 'Avenida Central', 'Rua da Paz', 'Travessa das Flores', 'Rua Sete', 'Alameda dos Pinheiros'];
const BAIRROS = ['Centro', 'Jardim Primavera', 'Vila Nova', 'Parque das Árvores', 'Bela Vista'];

interface Peca {
  id: string;
  codigo: string;
  descricao: string;
  custo: number;
  preco: number;
  promo: number | null;
  estoque: number;
}

export async function gerarDados(db: PGlite): Promise<void> {
  await db.transaction(async (tx) => {
    await popular(tx);
  });
}

async function popular(tx: Tx) {
  const q = (sql: string, params: unknown[] = []) => tx.query<Record<string, unknown>>(sql, params);
  const json = (v: unknown) => JSON.stringify(v);

  await q(`insert into public.usuarios_autorizados (user_id, nome, admin) values (auth.uid(), 'Usuária demo', true)`);
  await q(`update public.configuracoes set
             nome_loja = 'Loja Exemplo', telefone = '00900000000', instagram = '@loja.exemplo',
             chave_pix = 'pix@exemplo.com', nome_vendedora = 'Maria Exemplo', documento = '000.000.000-00',
             cidade = 'Cidade Exemplo', aplicar_encargos = true where id = 1`);

  // ---- Cadastros ---------------------------------------------------------
  const fornecedores: string[] = [];
  for (const nome of ['Distribuidora Alfa', 'Ateliê Beta', 'Atacado Gama', 'Embalagens Delta']) {
    const res = await q(`insert into public.fornecedores (nome, contato) values ($1, $2) returning id`, [nome, 'Atendimento']);
    fornecedores.push(String(res.rows[0].id));
  }
  const colecoes: string[] = [];
  for (const [nome, desc] of [['Verão', 'Peças leves e coloridas'], ['Clássicos', 'As que nunca saem de moda']]) {
    const res = await q(`insert into public.colecoes (nome, descricao) values ($1, $2) returning id`, [nome, desc]);
    colecoes.push(String(res.rows[0].id));
  }

  const pecas: Peca[] = [];
  let ordem = 0;
  for (const cat of CATEGORIAS) {
    const c = await q(`insert into public.categorias (nome, ordem) values ($1, $2) returning id`, [cat.nome, ordem++]);
    const catId = String(c.rows[0].id);
    let n = 100;
    for (const item of cat.itens) {
      for (const acabamento of ['dourado', 'prateado']) {
        if (r() < 0.25) continue;
        n += entre(1, 3);
        const codigo = `${cat.prefixo}-${n}`;
        const custo = entre(9, 55) + 0.5;
        const preco = Math.round(custo * (2 + r() * 0.6)) - 0.1;
        const promo = r() < 0.12 ? Math.round(preco * 0.8) - 0.1 : null;
        const entrada = entre(8, 220);
        const res = await q(
          `insert into public.pecas (codigo, descricao, categoria_id, fornecedor_id, custo, preco, preco_promocional, novidade, data_entrada)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id`,
          [codigo, `${item} ${acabamento}`, catId, sortear(fornecedores), custo, preco, promo, entrada < 25, diaISO(diasAtras(entrada))],
        );
        const id = String(res.rows[0].id);
        const estoque = entre(6, 15);
        await q(`insert into public.movimentos_estoque (peca_id, tipo, quantidade, motivo) values ($1, 'entrada', $2, 'Compra inicial')`, [id, estoque]);
        const arquivo = `demo/${cat.tipo}/${codigo.toLowerCase()}-${acabamento === 'dourado' ? 'd' : 'p'}.svg`;
        await q(`insert into public.fotos_peca (peca_id, caminho, caminho_mini, principal) values ($1, $2, $2, true)`, [id, arquivo]);
        if (r() < 0.3) await q(`insert into public.peca_colecao (peca_id, colecao_id) values ($1, $2)`, [id, sortear(colecoes)]);
        pecas.push({ id, codigo, descricao: `${item} ${acabamento}`, custo, preco, promo, estoque });
      }
    }
  }

  const clientes: { id: string; nome: string; telefone: string }[] = [];
  const usados = new Set<string>();
  for (let k = 0; k < 36; k++) {
    let nome = '';
    do nome = `${NOMES[k % NOMES.length]} ${sortear(SOBRENOMES)}`;
    while (usados.has(nome));
    usados.add(nome);
    const telefone = `0090000${String(1000 + k * 37).slice(-4)}`;
    const res = await q(
      `insert into public.clientes (nome, apelido, telefone, endereco, numero, bairro, cidade, criado_em)
       values ($1, $2, $3, $4, $5, $6, 'Cidade Exemplo', $7) returning id`,
      [nome, r() < 0.15 ? `${nome.split(' ')[0]} da feira` : null, telefone, sortear(RUAS), String(entre(10, 990)), sortear(BAIRROS), diasAtras(entre(160, 400)).toISOString()],
    );
    clientes.push({ id: String(res.rows[0].id), nome, telefone });
  }

  // ---- Meios e taxas ------------------------------------------------------
  const meios = (await q(`select id, nome, tipo from public.meios_cobranca`)).rows as { id: string; nome: string; tipo: string }[];
  const maquininha = meios.find((m) => m.tipo === 'maquininha')!;
  const link = meios.find((m) => m.tipo === 'link')!;
  const taxas = (await q(`select meio_id, bandeira, modalidade, parcelas, taxa_percentual::float as taxa from public.taxas_cartao`)).rows as {
    meio_id: string;
    bandeira: string;
    modalidade: string;
    parcelas: number;
    taxa: number;
  }[];
  const taxa = (meio: string, modalidade: string, parcelas: number, bandeira: string) =>
    (taxas.find((t) => t.meio_id === meio && t.modalidade === modalidade && t.parcelas === parcelas && t.bandeira === bandeira) ??
      taxas.find((t) => t.meio_id === meio && t.modalidade === modalidade && t.parcelas === parcelas))?.taxa ?? 0;

  // ---- Vendas (em ordem cronológica, para a numeração seguir as datas) ---
  const hoje = diaISO(new Date());
  const vendas: { id: string; cliente: string | null; total: number; forma: string; dias: number }[] = [];
  const reservaClientes = clientes.slice(-6); // ficam sem vendas: recebem saldo importado
  const compradoras = clientes.slice(0, -6);

  for (let dias = 150; dias >= 0; dias--) {
    const nVendas = dias === 0 ? 2 : r() < 0.55 ? entre(0, 2) : entre(1, 3);
    for (let v = 0; v < nVendas; v++) {
      const disponiveis = pecas.filter((p) => p.estoque > 0);
      if (!disponiveis.length) break;
      const itens: { peca_id: string; preco_unitario: number; [k: string]: unknown }[] = [];
      const qtdItens = r() < 0.65 ? 1 : entre(2, 3);
      for (let k = 0; k < qtdItens; k++) {
        const p = sortear(disponiveis);
        if (itens.some((i) => i.peca_id === p.id) || p.estoque <= 0) continue;
        p.estoque -= 1;
        itens.push({
          id: uuid(),
          peca_id: p.id,
          descricao: `${p.codigo} ${p.descricao}`,
          quantidade: 1,
          preco_unitario: p.promo ?? p.preco,
          custo_unitario: p.custo,
          desconto: 0,
        });
      }
      if (!itens.length) continue;
      const sorte = r();
      const forma =
        sorte < 0.2 ? 'dinheiro' : sorte < 0.48 ? 'pix' : sorte < 0.66 ? 'cartao_credito' : sorte < 0.74 ? 'cartao_debito' : sorte < 0.79 ? 'link' : 'crediario';
      const cliente = forma === 'crediario' || r() < 0.7 ? sortear(compradoras) : null;
      const subtotal = arred(itens.reduce((s, i) => s + i.preco_unitario, 0));
      const desconto = (forma === 'pix' || forma === 'dinheiro') && r() < 0.35 ? arred(subtotal * 0.05) : 0;
      const total = arred(subtotal - desconto);
      const data = diasAtras(dias, entre(9, 19));
      const venda: Record<string, unknown> = {
        id: uuid(),
        data: data.toISOString(),
        cliente_id: cliente?.id ?? null,
        subtotal,
        desconto,
        total,
        entrada: 0,
        forma_pagamento: forma,
        meio_id: null,
        bandeira: null,
        parcelas_cartao: null,
        taxa_percentual: null,
        valor_liquido: null,
        observacoes: '',
        itens,
        parcelas: [],
      };
      if (forma === 'cartao_credito' || forma === 'cartao_debito' || forma === 'link') {
        const meio = forma === 'link' ? link : maquininha;
        const parcelas = forma === 'cartao_debito' ? 1 : entre(1, 4);
        const bandeira = forma === 'link' ? null : r() < 0.8 ? 'visa_master' : 'elo_amex';
        const t = taxa(meio.id, forma === 'cartao_debito' ? 'debito' : 'credito', parcelas, bandeira ?? 'todas');
        Object.assign(venda, {
          meio_id: meio.id,
          bandeira,
          parcelas_cartao: parcelas,
          taxa_percentual: t,
          valor_liquido: arred(total * (1 - t / 100)),
        });
      }
      if (forma === 'crediario') {
        const entrada = r() < 0.4 ? arred(Math.round(total * 0.3)) : 0;
        const qtd = entre(2, 4);
        const restante = arred(total - entrada);
        const base = Math.floor((restante / qtd) * 100) / 100;
        const sobra = arred(restante - base * qtd);
        const primeiro = somarMeses(diaISO(data), 1);
        const lista = [];
        if (entrada > 0)
          lista.push({ id: uuid(), numero: 1, total_parcelas: qtd + 1, vencimento: diaISO(data), valor: entrada, paga: true, forma: 'pix', multa_percentual: 1, juros_mes_percentual: 0.5 });
        for (let k = 0; k < qtd; k++)
          lista.push({
            id: uuid(),
            numero: lista.length + 1,
            total_parcelas: qtd + (entrada > 0 ? 1 : 0),
            vencimento: somarMeses(primeiro, k),
            valor: arred(base + (k === 0 ? sobra : 0)),
            paga: false,
            multa_percentual: 1,
            juros_mes_percentual: 0.5,
          });
        Object.assign(venda, { entrada, parcelas: lista });
      }
      await q(`select public.registrar_venda($1::jsonb)`, [json(venda)]);
      vendas.push({ id: String(venda.id), cliente: cliente?.id ?? null, total, forma, dias });
    }
  }

  // ---- Pagamentos do crediário -------------------------------------------
  const parcelas = (
    await q(`select id, cliente_id, vencimento::text as vencimento, valor::float as valor from public.parcelas
              where status = 'aberta' and vencimento < $1::date order by vencimento`, [hoje])
  ).rows as { id: string; cliente_id: string; vencimento: string; valor: number }[];
  for (const p of parcelas) {
    const atraso = Math.round((Date.parse(hoje) - Date.parse(p.vencimento)) / DIA);
    // As mais antigas quase sempre foram pagas; das recentes, algumas ficam em atraso.
    const paga = atraso > 45 ? r() < 0.97 : atraso > 15 ? r() < 0.85 : r() < 0.7;
    if (!paga) continue;
    const parcial = r() < 0.05;
    const valor = parcial ? arred(p.valor / 2) : p.valor;
    const quando = new Date(Date.parse(`${p.vencimento}T15:00:00`) + entre(-2, 3) * DIA);
    if (quando.getTime() > Date.now()) quando.setTime(Date.now() - DIA);
    await q(`select public.registrar_pagamento($1::jsonb)`, [
      json({
        id: uuid(),
        cliente_id: p.cliente_id,
        data: quando.toISOString(),
        valor,
        desconto: 0,
        forma: sortear(['pix', 'pix', 'dinheiro']),
        observacoes: '',
        origem: 'celular',
        itens: [{ id: uuid(), parcela_id: p.id, valor, desconto: 0 }],
      }),
    ]);
  }

  // ---- Cartão: o que já caiu na conta está conferido ----------------------
  await q(`update public.recebiveis_cartao set conferido_em = (data_prevista + 1)::timestamptz
            where data_prevista < current_date - 2`);

  // ---- Correções: uma venda cancelada com estorno e outra virando crédito ---
  const canceladas = vendas.filter((v) => v.cliente && (v.forma === 'pix' || v.forma === 'dinheiro') && v.dias > 10 && v.dias < 60);
  if (canceladas[0]) await q(`select public.cancelar_venda($1, 'Cliente desistiu da peça', 'estornar')`, [canceladas[0].id]);
  if (canceladas[3]) await q(`select public.cancelar_venda($1, 'Troca por outro modelo', 'credito')`, [canceladas[3].id]);

  // ---- Lembretes de cobrança já enviados ----------------------------------
  const atrasadas = (
    await q(`select cliente_id, array_agg(id) as ids, sum(valor - valor_pago)::float as saldo from public.parcelas
              where status = 'aberta' and vencimento < current_date group by cliente_id limit 2`)
  ).rows as { cliente_id: string; ids: string[]; saldo: number }[];
  for (const a of atrasadas.slice(0, 1))
    await q(`insert into public.lembretes (cliente_id, tipo, parcelas, valor, enviado_em) values ($1, 'atraso', $2::uuid[], $3, now() - interval '2 days')`, [
      a.cliente_id,
      `{${a.ids.join(',')}}`,
      arred(a.saldo),
    ]);

  // ---- Saldos de abertura importados (a conferir) -------------------------
  for (const c of reservaClientes.slice(0, 5)) {
    const parcelasAbertas = entre(1, 4);
    await q(
      `insert into public.saldos_importados (cliente_id, valor, parcelas, ultimo_vencimento, observacoes) values ($1, $2, $3, $4, $5)`,
      [c.id, arred(entre(60, 420) + 0.9), parcelasAbertas, diaISO(diasAtras(entre(20, 120))), 'Importado da planilha anterior'],
    );
  }

  // ---- Contas a pagar -----------------------------------------------------
  const contas: [string, number, number, number, number][] = [
    // descrição, fornecedor, valor total, parcelas, dias até o 1º vencimento (negativo = já venceu)
    ['Reposição de estoque', 0, 1260, 3, -25],
    ['Compra de peças', 1, 640, 2, -4],
    ['Embalagens e sacolinhas', 3, 189.9, 1, 4],
    ['Reposição de estoque', 2, 980, 2, 12],
  ];
  for (const [descricao, forn, total, n, dias] of contas) {
    const lancamento = uuid();
    const valor = arred(total / n);
    for (let k = 0; k < n; k++) {
      const venc = somarMeses(diaISO(new Date(Date.now() + dias * DIA)), k);
      const res = await q(
        `insert into public.contas_pagar (lancamento_id, fornecedor_id, descricao, numero, total_parcelas, vencimento, valor)
         values ($1, $2, $3, $4, $5, $6, $7) returning id`,
        [lancamento, fornecedores[forn], descricao, k + 1, n, venc, valor],
      );
      if (venc < hoje && !(dias === -4))
        await q(`select public.pagar_conta($1::jsonb)`, [json({ id: uuid(), conta_id: res.rows[0].id, data: venc, valor, forma: 'pix' })]);
    }
  }
  await q(
    `insert into public.contas_pagar (lancamento_id, descricao, vencimento, valor) values ($1, 'Taxa do espaço na feira', $2, 120)`,
    [uuid(), diaISO(new Date(Date.now() + 9 * DIA))],
  );

  // ---- Um catálogo salvo ----------------------------------------------------
  await q(`insert into public.catalogos (slug, titulo, modo, colecao_id) values ('verao', 'Novidades de verão', 'estoque', $1)`, [colecoes[0]]);
}
