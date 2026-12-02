/**
 * Mini-PostgREST para a demo: traduz as requisições HTTP que o supabase-js
 * monta (/rest/v1/tabela?select=...&coluna=eq.valor, /rest/v1/rpc/funcao)
 * para SQL e executa no Postgres que roda no navegador (PGlite).
 *
 * Cobre o que o app usa: select com colunas, apelidos, casts e recursos
 * embutidos (muitos-para-um e um-para-muitos, inclusive !inner), filtros
 * (eq, neq, gt, gte, lt, lte, like, ilike, is, in, cs, not.*, or/and),
 * order, limit/offset, count=exact, single/maybeSingle, insert, upsert
 * (merge/ignore), update, delete, return=representation e RPC.
 *
 * O JSON das linhas é montado pelo próprio Postgres (json_agg), como no
 * PostgREST: números, datas e timestamps saem no mesmo formato.
 */

export type Executar = (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;

interface ChaveEstrangeira {
  nome: string;
  tabela: string;
  colunas: string[];
  ref: string;
  refColunas: string[];
}

interface Funcao {
  args: { nome: string; tipo: string }[];
  conjunto: boolean;
  composto: boolean;
  vazio: boolean;
}

export interface Metadados {
  fks: ChaveEstrangeira[];
  pks: Map<string, string[]>;
  funcoes: Map<string, Funcao>;
}

export interface Resposta {
  status: number;
  corpo: string;
  cabecalhos?: Record<string, string>;
}

export class ErroPostgrest extends Error {
  status: number;
  code: string;
  details: string | null;
  hint: string | null;
  constructor(status: number, code: string, message: string, details: string | null = null, hint: string | null = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
    this.hint = hint;
  }
}

// ---------------------------------------------------------------------
// Metadados do banco (lidos uma vez)
// ---------------------------------------------------------------------
export async function lerMetadados(exec: Executar): Promise<Metadados> {
  const fks = await exec(`
    select c.conname as nome, cl.relname as tabela, rf.relname as ref,
      (select string_agg(a.attname, ',' order by k.o) from unnest(c.conkey) with ordinality k(n, o)
         join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.n) as colunas,
      (select string_agg(a.attname, ',' order by k.o) from unnest(c.confkey) with ordinality k(n, o)
         join pg_attribute a on a.attrelid = c.confrelid and a.attnum = k.n) as ref_colunas
    from pg_constraint c
    join pg_class cl on cl.oid = c.conrelid
    join pg_class rf on rf.oid = c.confrelid
    join pg_namespace n on n.oid = cl.relnamespace
    where c.contype = 'f' and n.nspname = 'public'`);
  const pks = await exec(`
    select cl.relname as tabela, string_agg(a.attname, ',') as colunas
    from pg_index i
    join pg_class cl on cl.oid = i.indrelid
    join pg_namespace n on n.oid = cl.relnamespace
    join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any (i.indkey)
    where i.indisprimary and n.nspname = 'public'
    group by cl.relname`);
  const funcoes = await exec(`
    select p.proname as nome, p.proretset as conjunto,
           p.prorettype = 'void'::regtype as vazio,
           (t.typtype = 'c' or p.prorettype = 'record'::regtype) as composto,
           coalesce(array_to_string(p.proargnames, ','), '') as nomes,
           coalesce(array_to_string(p.proargmodes::text[], ','), '') as modos,
           coalesce((select string_agg(format_type(x, null), '|' order by o)
                       from unnest(coalesce(p.proallargtypes, p.proargtypes::oid[])) with ordinality u(x, o)), '') as tipos
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    join pg_type t on t.oid = p.prorettype
    where n.nspname = 'public'`);

  const mapaFuncoes = new Map<string, Funcao>();
  for (const f of funcoes.rows) {
    const nomes = String(f.nomes).split(',').filter(Boolean);
    const tipos = String(f.tipos).split('|').filter(Boolean);
    const modos = String(f.modos).split(',').filter(Boolean);
    const args: Funcao['args'] = [];
    tipos.forEach((tipo, k) => {
      const modo = modos[k] ?? 'i';
      if (['i', 'b', 'v'].includes(modo) && nomes[k]) args.push({ nome: nomes[k], tipo });
    });
    mapaFuncoes.set(String(f.nome), { args, conjunto: !!f.conjunto, composto: !!f.composto, vazio: !!f.vazio });
  }

  return {
    fks: fks.rows.map((r) => ({
      nome: String(r.nome),
      tabela: String(r.tabela),
      ref: String(r.ref),
      colunas: String(r.colunas).split(','),
      refColunas: String(r.ref_colunas).split(','),
    })),
    pks: new Map(pks.rows.map((r) => [String(r.tabela), String(r.colunas).split(',')])),
    funcoes: mapaFuncoes,
  };
}

// ---------------------------------------------------------------------
// Utilidades de texto
// ---------------------------------------------------------------------
const id = (nome: string) => `"${nome.replace(/"/g, '""')}"`;

/** Divide por vírgulas de nível 0 (fora de parênteses e aspas). */
function dividir(texto: string, sep = ','): string[] {
  const partes: string[] = [];
  let nivel = 0;
  let aspas = false;
  let atual = '';
  for (let k = 0; k < texto.length; k++) {
    const c = texto[k];
    if (c === '"' && texto[k - 1] !== '\\') aspas = !aspas;
    if (!aspas) {
      if (c === '(') nivel++;
      if (c === ')') nivel--;
      if (c === sep && nivel === 0) {
        partes.push(atual);
        atual = '';
        continue;
      }
    }
    atual += c;
  }
  if (atual !== '') partes.push(atual);
  return partes;
}

function semAspas(v: string): string {
  return v.length >= 2 && v.startsWith('"') && v.endsWith('"') ? v.slice(1, -1).replace(/\\"/g, '"') : v;
}

// ---------------------------------------------------------------------
// select=...
// ---------------------------------------------------------------------
type ItemSelect =
  | { tipo: 'tudo' }
  | { tipo: 'coluna'; nome: string; apelido: string | null; cast: string | null }
  | { tipo: 'embutido'; apelido: string; tabela: string; dicas: string[]; inner: boolean; itens: ItemSelect[] };

export function lerSelect(texto: string | null): ItemSelect[] {
  if (!texto || texto === '*') return [{ tipo: 'tudo' }];
  return dividir(texto).map((parte): ItemSelect => {
    const p = parte.trim();
    if (p === '*') return { tipo: 'tudo' };
    const abre = p.indexOf('(');
    if (abre > 0 && p.endsWith(')')) {
      const cabeca = p.slice(0, abre);
      const dentro = p.slice(abre + 1, -1);
      const [apelidoOuNome, resto] = cabeca.includes(':') ? cabeca.split(':') : [null, cabeca];
      const [tabela, ...dicas] = (resto ?? cabeca).split('!');
      const inner = dicas.includes('inner');
      return {
        tipo: 'embutido',
        apelido: apelidoOuNome ?? tabela,
        tabela,
        dicas: dicas.filter((d) => d !== 'inner' && d !== 'left'),
        inner,
        itens: lerSelect(dentro),
      };
    }
    const [antes, cast] = p.split('::');
    const [apelido, nome] = antes.includes(':') ? antes.split(':') : [null, antes];
    return { tipo: 'coluna', nome, apelido, cast: cast ?? null };
  });
}

interface Relacao {
  muitosParaUm: boolean;
  /** pares [coluna do pai, coluna do filho] */
  pares: [string, string][];
}

function resolverRelacao(meta: Metadados, pai: string, filho: string, dicas: string[]): Relacao {
  const confere = (fk: ChaveEstrangeira) => dicas.length === 0 || dicas.some((d) => d === fk.nome || fk.colunas.includes(d));
  const m2o = meta.fks.find((fk) => fk.tabela === pai && fk.ref === filho && confere(fk));
  if (m2o) return { muitosParaUm: true, pares: m2o.colunas.map((c, k) => [c, m2o.refColunas[k]]) };
  const o2m = meta.fks.find((fk) => fk.tabela === filho && fk.ref === pai && confere(fk));
  if (o2m) return { muitosParaUm: false, pares: o2m.refColunas.map((c, k) => [c, o2m.colunas[k]]) };
  throw new ErroPostgrest(400, 'PGRST200', `Não há relação entre '${pai}' e '${filho}'`);
}

// ---------------------------------------------------------------------
// Filtros
// ---------------------------------------------------------------------
class Parametros {
  lista: unknown[] = [];
  add(v: unknown): string {
    this.lista.push(v);
    return `$${this.lista.length}`;
  }
}

const OPERADORES: Record<string, string> = { eq: '=', neq: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' };

function expressaoColuna(alias: string, coluna: string): string {
  if (coluna.includes('->')) {
    const [base, ...resto] = coluna.split(/(->>?)/);
    return `${alias}.${id(base)}${resto.map((r) => (r.startsWith('->') ? r : `'${r.replace(/'/g, "''")}'`)).join('')}`;
  }
  return `${alias}.${id(coluna)}`;
}

/** "col.op.valor" ou "col.not.op.valor" (dentro de or/and) ou só "op.valor" (parâmetro de URL). */
function condicao(alias: string, coluna: string, expr: string, ps: Parametros): string {
  let negar = false;
  let resto = expr;
  if (resto.startsWith('not.')) {
    negar = true;
    resto = resto.slice(4);
  }
  const ponto = resto.indexOf('.');
  const op = ponto < 0 ? resto : resto.slice(0, ponto);
  const valor = ponto < 0 ? '' : resto.slice(ponto + 1);
  const col = expressaoColuna(alias, coluna);
  let sql: string;
  if (op in OPERADORES) sql = `${col} ${OPERADORES[op]} ${ps.add(semAspas(valor))}`;
  else if (op === 'like' || op === 'ilike')
    sql = `${col}::text ${op === 'like' ? 'like' : 'ilike'} ${ps.add(semAspas(valor).replace(/\*/g, '%'))}`;
  else if (op === 'is') {
    const v = valor.toLowerCase();
    sql = `${col} is ${v === 'null' ? 'null' : v === 'true' ? 'true' : v === 'false' ? 'false' : 'unknown'}`;
  } else if (op === 'in') {
    const itens = dividir(valor.replace(/^\(/, '').replace(/\)$/, '')).map(semAspas);
    sql = itens.length ? `${col} in (${itens.map((v) => ps.add(v)).join(', ')})` : 'false';
  } else if (op === 'cs') sql = `${col} @> ${ps.add(valor)}`;
  else if (op === 'cd') sql = `${col} <@ ${ps.add(valor)}`;
  else throw new ErroPostgrest(400, 'PGRST100', `Operador não suportado na demo: ${op}`);
  return negar ? `not (${sql})` : sql;
}

/** or=(a.eq.1,and(b.gt.2,c.is.null)) */
function logica(alias: string, tipo: 'or' | 'and', texto: string, ps: Parametros): string {
  const corpo = texto.replace(/^\(/, '').replace(/\)$/, '');
  const partes = dividir(corpo).map((parte) => {
    let p = parte.trim();
    let negar = false;
    if (p.startsWith('not.')) {
      negar = true;
      p = p.slice(4);
    }
    let sql: string;
    if (p.startsWith('or(') || p.startsWith('and(')) {
      const t = p.startsWith('or(') ? 'or' : 'and';
      sql = logica(alias, t, p.slice(t.length), ps);
    } else {
      const ponto = p.indexOf('.');
      sql = condicao(alias, p.slice(0, ponto), p.slice(ponto + 1), ps);
    }
    return negar ? `not (${sql})` : sql;
  });
  return `(${partes.join(tipo === 'or' ? ' or ' : ' and ')})`;
}

const RESERVADOS = new Set(['select', 'order', 'limit', 'offset', 'columns', 'on_conflict']);

interface Filtros {
  /** condições da tabela principal */
  raiz: string[];
  /** condições por caminho de recurso embutido ("cliente", "venda.cliente") */
  embutidos: Map<string, { chave: string; expr: string }[]>;
}

function lerFiltros(busca: URLSearchParams): Filtros {
  const f: Filtros = { raiz: [], embutidos: new Map() };
  busca.forEach((valor, chave) => {
    if (RESERVADOS.has(chave) || /\.(limit|offset|order)$/.test(chave)) return;
    const caminho = chave.split('.');
    const ultima = caminho[caminho.length - 1];
    if (caminho.length > 1) {
      const dono = caminho.slice(0, -1).join('.');
      const lista = f.embutidos.get(dono) ?? [];
      lista.push({ chave: ultima, expr: valor });
      f.embutidos.set(dono, lista);
    } else f.raiz.push(`${chave}\u0000${valor}`);
  });
  return f;
}

function sqlFiltros(alias: string, filtros: { chave: string; expr: string }[], ps: Parametros): string[] {
  return filtros.map(({ chave, expr }) =>
    chave === 'or' || chave === 'and' ? logica(alias, chave, expr, ps) : chave === 'not.or' || chave === 'not.and'
      ? `not ${logica(alias, chave.slice(4) as 'or' | 'and', expr, ps)}`
      : condicao(alias, chave, expr, ps),
  );
}

function filtrosRaiz(f: Filtros): { chave: string; expr: string }[] {
  return f.raiz.map((r) => {
    const [chave, expr] = r.split('\u0000');
    return { chave, expr };
  });
}

// ---------------------------------------------------------------------
// Projeção (colunas + embutidos)
// ---------------------------------------------------------------------
interface Contexto {
  meta: Metadados;
  ps: Parametros;
  filtros: Filtros;
  contador: { n: number };
  /** condições extras na tabela principal (vindas de !inner) */
  extrasRaiz: string[];
}

function projetar(itens: ItemSelect[], tabela: string, alias: string, caminho: string, ctx: Contexto, extras: string[]): string[] {
  const colunas: string[] = [];
  for (const it of itens) {
    if (it.tipo === 'tudo') colunas.push(`${alias}.*`);
    else if (it.tipo === 'coluna') {
      const expr = `${expressaoColuna(alias, it.nome)}${it.cast ? `::${it.cast}` : ''}`;
      colunas.push(`${expr} as ${id(it.apelido ?? it.nome.split('->').pop()!.replace(/>/g, ''))}`);
    } else {
      const rel = resolverRelacao(ctx.meta, tabela, it.tabela, it.dicas);
      const a2 = `e${++ctx.contador.n}`;
      const sub = caminho ? `${caminho}.${it.apelido}` : it.apelido;
      const juncao = rel.pares.map(([pai, filho]) => `${a2}.${id(filho)} = ${alias}.${id(pai)}`);
      const filtrosSub = sqlFiltros(a2, ctx.filtros.embutidos.get(sub) ?? ctx.filtros.embutidos.get(it.tabela) ?? [], ctx.ps);
      const extrasSub: string[] = [];
      const cols = projetar(it.itens, it.tabela, a2, sub, ctx, extrasSub);
      const onde = [...juncao, ...filtrosSub, ...extrasSub].join(' and ');
      if (rel.muitosParaUm)
        colunas.push(
          `(select row_to_json(x) from (select ${cols.join(', ')} from public.${id(it.tabela)} ${a2} where ${onde} limit 1) x) as ${id(it.apelido)}`,
        );
      else
        colunas.push(
          `coalesce((select json_agg(x) from (select ${cols.join(', ')} from public.${id(it.tabela)} ${a2} where ${onde}) x), '[]'::json) as ${id(it.apelido)}`,
        );
      if (it.inner) extras.push(`exists (select 1 from public.${id(it.tabela)} ${a2} where ${onde})`);
    }
  }
  return colunas;
}

function lerOrdem(texto: string | null, alias: string): string {
  if (!texto) return '';
  const partes = dividir(texto).map((p) => {
    const [col, ...mods] = p.split('.');
    const dir = mods.includes('desc') ? 'desc' : 'asc';
    const nulls = mods.includes('nullsfirst') ? ' nulls first' : mods.includes('nullslast') ? ' nulls last' : '';
    return `${expressaoColuna(alias, col)} ${dir}${nulls}`;
  });
  return ` order by ${partes.join(', ')}`;
}

// ---------------------------------------------------------------------
// Requisições
// ---------------------------------------------------------------------
export interface Requisicao {
  metodo: string;
  caminho: string; // depois de /rest/v1/
  busca: URLSearchParams;
  cabecalhos: Headers;
  corpo: unknown;
}

function prefere(cab: Headers, chave: string): string | null {
  const p = cab.get('Prefer') ?? '';
  const m = p.match(new RegExp(`${chave}=([a-z-]+)`));
  return m ? m[1] : null;
}

function respostaLinhas(linhas: unknown[], req: Requisicao, total?: number, inicio = 0): Resposta {
  const cab: Record<string, string> = { 'Content-Type': 'application/json' };
  if (total !== undefined) cab['Content-Range'] = linhas.length ? `${inicio}-${inicio + linhas.length - 1}/${total}` : `*/${total}`;
  const objeto = (req.cabecalhos.get('Accept') ?? '').includes('vnd.pgrst.object');
  if (objeto) {
    if (linhas.length !== 1)
      throw new ErroPostgrest(
        406,
        'PGRST116',
        'JSON object requested, multiple (or no) rows returned',
        `The result contains ${linhas.length} rows`,
      );
    return { status: 200, corpo: JSON.stringify(linhas[0]), cabecalhos: cab };
  }
  return { status: 200, corpo: req.metodo === 'HEAD' ? '' : JSON.stringify(linhas), cabecalhos: cab };
}

async function lerTabela(exec: Executar, meta: Metadados, tabela: string, req: Requisicao): Promise<Resposta> {
  const ps = new Parametros();
  const filtros = lerFiltros(req.busca);
  const ctx: Contexto = { meta, ps, filtros, contador: { n: 0 }, extrasRaiz: [] };
  const extras: string[] = [];
  const cols = projetar(lerSelect(req.busca.get('select')), tabela, 't0', '', ctx, extras);
  const onde = [...sqlFiltros('t0', filtrosRaiz(filtros), ps), ...extras];
  const where = onde.length ? ` where ${onde.join(' and ')}` : '';
  const limite = req.busca.get('limit');
  const inicio = Number(req.busca.get('offset') ?? 0);
  const sql =
    `select coalesce(json_agg(x), '[]'::json) as j from (select ${cols.join(', ')} from public.${id(tabela)} t0${where}` +
    `${lerOrdem(req.busca.get('order'), 't0')}${limite ? ` limit ${Number(limite)}` : ''}${inicio ? ` offset ${inicio}` : ''}) x`;
  const r = await exec(sql, ps.lista);
  const linhas = (r.rows[0]?.j as unknown[]) ?? [];
  let total: number | undefined;
  if (prefere(req.cabecalhos, 'count')) {
    const c = await exec(`select count(*)::int as n from public.${id(tabela)} t0${where}`, ps.lista);
    total = Number(c.rows[0]?.n ?? 0);
  }
  return respostaLinhas(linhas, req, total, inicio);
}

/** Envolve um comando com "returning t0.*" e projeta o retorno como o select pedido. */
async function devolver(exec: Executar, meta: Metadados, tabela: string, req: Requisicao, comando: string, ps: Parametros): Promise<Resposta> {
  const representacao = prefere(req.cabecalhos, 'return') === 'representation';
  if (!representacao) {
    await exec(comando, ps.lista);
    return { status: req.metodo === 'POST' ? 201 : 204, corpo: '' };
  }
  const ctx: Contexto = { meta, ps, filtros: { raiz: [], embutidos: new Map() }, contador: { n: 0 }, extrasRaiz: [] };
  const cols = projetar(lerSelect(req.busca.get('select')), tabela, 't0', '', ctx, []);
  const r = await exec(
    `with r as (${comando}) select coalesce(json_agg(x), '[]'::json) as j from (select ${cols.join(', ')} from r t0) x`,
    ps.lista,
  );
  const res = respostaLinhas((r.rows[0]?.j as unknown[]) ?? [], req);
  return { ...res, status: req.metodo === 'POST' ? 201 : 200 };
}

async function inserir(exec: Executar, meta: Metadados, tabela: string, req: Requisicao): Promise<Resposta> {
  const linhas = (Array.isArray(req.corpo) ? req.corpo : [req.corpo]) as Record<string, unknown>[];
  const doParam = req.busca.get('columns');
  const colunas = doParam ? doParam.split(',').map(semAspas) : [...new Set(linhas.flatMap((l) => Object.keys(l)))];
  const ps = new Parametros();
  const lista = colunas.map(id).join(', ');
  let comando = `insert into public.${id(tabela)} as t0 (${lista}) select ${lista} from json_populate_recordset(null::public.${id(tabela)}, ${ps.add(JSON.stringify(linhas))}::json)`;
  const resolucao = prefere(req.cabecalhos, 'resolution');
  if (resolucao) {
    const alvo = req.busca.get('on_conflict')?.split(',') ?? meta.pks.get(tabela) ?? ['id'];
    if (resolucao === 'ignore-duplicates') comando += ` on conflict (${alvo.map(id).join(', ')}) do nothing`;
    else {
      const sets = colunas.filter((c) => !alvo.includes(c)).map((c) => `${id(c)} = excluded.${id(c)}`);
      comando += ` on conflict (${alvo.map(id).join(', ')}) ${sets.length ? `do update set ${sets.join(', ')}` : 'do nothing'}`;
    }
  }
  comando += ' returning t0.*';
  return devolver(exec, meta, tabela, req, comando, ps);
}

async function atualizar(exec: Executar, meta: Metadados, tabela: string, req: Requisicao): Promise<Resposta> {
  const valores = (req.corpo ?? {}) as Record<string, unknown>;
  const colunas = Object.keys(valores);
  if (!colunas.length) throw new ErroPostgrest(400, 'PGRST102', 'Nada para atualizar');
  const ps = new Parametros();
  const json = ps.add(JSON.stringify(valores));
  const onde = sqlFiltros('t0', filtrosRaiz(lerFiltros(req.busca)), ps);
  const comando =
    `update public.${id(tabela)} as t0 set ${colunas.map((c) => `${id(c)} = r.${id(c)}`).join(', ')} ` +
    `from json_populate_record(null::public.${id(tabela)}, ${json}::json) as r` +
    `${onde.length ? ` where ${onde.join(' and ')}` : ''} returning t0.*`;
  return devolver(exec, meta, tabela, req, comando, ps);
}

async function apagar(exec: Executar, meta: Metadados, tabela: string, req: Requisicao): Promise<Resposta> {
  const ps = new Parametros();
  const onde = sqlFiltros('t0', filtrosRaiz(lerFiltros(req.busca)), ps);
  const comando = `delete from public.${id(tabela)} as t0${onde.length ? ` where ${onde.join(' and ')}` : ''} returning t0.*`;
  return devolver(exec, meta, tabela, req, comando, ps);
}

function valorArgumento(v: unknown, tipo: string): unknown {
  if (v === null || v === undefined) return null;
  if (tipo.endsWith('[]') && Array.isArray(v))
    return `{${v.map((x) => (x === null ? 'NULL' : `"${String(x).replace(/(["\\])/g, '\\$1')}"`)).join(',')}}`;
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

async function chamarFuncao(exec: Executar, meta: Metadados, nome: string, req: Requisicao): Promise<Resposta> {
  const f = meta.funcoes.get(nome);
  if (!f) throw new ErroPostgrest(404, 'PGRST202', `Could not find the function public.${nome}`);
  const args = (req.corpo ?? {}) as Record<string, unknown>;
  const ps = new Parametros();
  const lista = f.args
    .filter((a) => a.nome in args)
    .map((a) => `${id(a.nome)} => ${ps.add(valorArgumento(args[a.nome], a.tipo))}::${a.tipo}`)
    .join(', ');
  const chamada = `public.${id(nome)}(${lista})`;
  if (f.conjunto || f.composto) {
    if (!f.conjunto) {
      const r = await exec(`select row_to_json(x) as j from ${chamada} x`, ps.lista);
      return { status: 200, corpo: JSON.stringify(r.rows[0]?.j ?? null), cabecalhos: { 'Content-Type': 'application/json' } };
    }
    const filtros = lerFiltros(req.busca);
    const onde = sqlFiltros('t0', filtrosRaiz(filtros), ps);
    const limite = req.busca.get('limit');
    const r = await exec(
      `select coalesce(json_agg(x), '[]'::json) as j from (select t0.* from ${chamada} t0` +
        `${onde.length ? ` where ${onde.join(' and ')}` : ''}${lerOrdem(req.busca.get('order'), 't0')}` +
        `${limite ? ` limit ${Number(limite)}` : ''}) x`,
      ps.lista,
    );
    return respostaLinhas((r.rows[0]?.j as unknown[]) ?? [], req);
  }
  if (f.vazio) {
    await exec(`select ${chamada}`, ps.lista);
    return { status: 204, corpo: '' };
  }
  const r = await exec(`select to_json(${chamada}) as j`, ps.lista);
  return { status: 200, corpo: JSON.stringify(r.rows[0]?.j ?? null), cabecalhos: { 'Content-Type': 'application/json' } };
}

/** Atende uma requisição /rest/v1/... */
export async function atender(exec: Executar, meta: Metadados, req: Requisicao): Promise<Resposta> {
  const partes = req.caminho.split('/').filter(Boolean);
  if (partes[0] === 'rpc') return chamarFuncao(exec, meta, partes[1], req);
  const tabela = partes[0];
  switch (req.metodo) {
    case 'GET':
    case 'HEAD':
      return lerTabela(exec, meta, tabela, req);
    case 'POST':
      return inserir(exec, meta, tabela, req);
    case 'PATCH':
      return atualizar(exec, meta, tabela, req);
    case 'DELETE':
      return apagar(exec, meta, tabela, req);
    default:
      throw new ErroPostgrest(405, 'PGRST000', `Método ${req.metodo} não suportado`);
  }
}
