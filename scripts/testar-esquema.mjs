// Teste rápido do backend sem servidor: carrega o esquema, o seed e os dados
// fictícios da demo num Postgres em memória (PGlite) e faz algumas consultas
// pelo mini-PostgREST da demo, do jeito que o supabase-js faria.
// Uso: npm run testar:sql
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { gerarDados } from '../src/demo/dados.ts';
import { atender, lerMetadados } from '../src/demo/postgrest.ts';

const ler = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const db = new PGlite();
await db.exec(`set timezone to 'UTC'`);
await db.exec(ler('src/demo/preludio.sql'));
await db.exec(ler('supabase/migrations/20260101000000_esquema.sql'));
await db.exec(ler('supabase/seed.sql'));
const t0 = Date.now();
await gerarDados(db);
console.log(`dados gerados em ${Date.now() - t0} ms`);

const exec = (sql, params) => db.query(sql, params);
const meta = await lerMetadados(exec);
async function get(caminho, cab = {}) {
  const url = new URL(`http://x/${caminho}`);
  const [tabela] = url.pathname.slice(1).split('?');
  const r = await atender(exec, meta, { metodo: 'GET', caminho: tabela, busca: url.searchParams, cabecalhos: new Headers(cab), corpo: undefined });
  return { ...r, dados: r.corpo ? JSON.parse(r.corpo) : null };
}
async function rpc(nome, args) {
  const r = await atender(exec, meta, { metodo: 'POST', caminho: `rpc/${nome}`, busca: new URLSearchParams(), cabecalhos: new Headers(), corpo: args });
  return r.corpo ? JSON.parse(r.corpo) : null;
}

const contagem = await db.query(`select
  (select count(*) from public.pecas)::int as pecas, (select count(*) from public.clientes)::int as clientes,
  (select count(*) from public.vendas)::int as vendas, (select count(*) from public.parcelas where status = 'aberta')::int as abertas,
  (select count(*) from public.pagamentos)::int as pagamentos, (select count(*) from public.recebiveis_cartao)::int as recebiveis,
  (select count(*) from public.contas_pagar)::int as contas, (select count(*) from public.alertas)::int as alertas`);
console.log(contagem.rows[0]);

const pecas = await get(`pecas?select=id,codigo,preco,categoria:categorias(nome),fotos_peca(caminho_mini,principal)&ativo=eq.true&order=codigo&limit=2`);
console.log('pecas', JSON.stringify(pecas.dados));
const parc = await get(`parcelas?select=id,valor,status,venda:vendas(numero)&status=in.(aberta,a_conferir)&cliente_id=not.is.null&limit=1`);
console.log('parcelas', JSON.stringify(parc.dados));
const rec = await get(`recebiveis_cartao?select=id,liquido,venda:vendas(numero,data,cliente:clientes(nome))&ativo=eq.true&or=(conferido_em.is.null,conferido_em.gte.2020-01-01T00:00:00.000Z)&limit=1`);
console.log('recebiveis', JSON.stringify(rec.dados));
const inner = await get(`vendas?select=id,numero,cliente:clientes!inner(nome)&order=numero.desc&limit=1`, { Prefer: 'count=exact' });
console.log('inner', JSON.stringify(inner.dados), inner.cabecalhos?.['Content-Range']);
const cfg = await get(`configuracoes?select=nome_loja,multa_percentual&id=eq.1`, { Accept: 'application/vnd.pgrst.object+json' });
console.log('config', cfg.corpo);
console.log('fluxo', JSON.stringify((await rpc('relatorio_fluxo', { p_semanas: 2 })).slice(0, 2)));
console.log('lucro', JSON.stringify((await rpc('relatorio_lucro', { p_de: '2020-01-01', p_ate: '2100-01-01' })).slice(-1)));
const umaVenda = (await db.query(`select id from public.vendas where status = 'concluida' limit 1`)).rows[0].id;
console.log('previa', JSON.stringify(await rpc('previa_cancelamento', { p_id: umaVenda })).slice(0, 120));
console.log('catalogo', JSON.stringify(await rpc('catalogo_publico', { p_slug: 'verao' })).slice(0, 120));
console.log('nomes', JSON.stringify(await rpc('nomes_usuarios', {})));
const ins = await atender(exec, meta, {
  metodo: 'POST', caminho: 'lembretes', busca: new URLSearchParams({ on_conflict: 'id' }),
  cabecalhos: new Headers({ Prefer: 'resolution=ignore-duplicates,return=representation' }),
  corpo: { id: crypto.randomUUID(), cliente_id: (await db.query(`select id from public.clientes limit 1`)).rows[0].id, tipo: 'lembrete', parcelas: [], valor: 10, enviado_em: new Date().toISOString() },
});
console.log('upsert', ins.status, ins.corpo.slice(0, 80));
const upd = await atender(exec, meta, {
  metodo: 'PATCH', caminho: 'recebiveis_cartao', busca: new URLSearchParams({ id: `eq.${(await db.query(`select id from public.recebiveis_cartao limit 1`)).rows[0].id}`, select: 'id' }),
  cabecalhos: new Headers({ Prefer: 'return=representation' }), corpo: { conferido_em: null },
});
console.log('patch', upd.status, upd.corpo);
