/**
 * "Servidor" da demo, todo no navegador.
 *
 * O supabase-js da demo recebe um fetch próprio (fetchDemo) que, em vez de
 * ir à internet, atende aqui:
 *   /rest/v1/...      → mini-PostgREST sobre o PGlite (Postgres em WASM, guardado no IndexedDB)
 *   /auth/v1/...      → login fictício (qualquer e-mail e senha entram)
 *   /storage/v1/...   → fotos guardadas no IndexedDB do aparelho
 *   /functions/v1/... → indisponível (push e aviso diário dependem de servidor)
 *
 * O banco é criado com o MESMO esquema de supabase/migrations e as mesmas
 * funções PL/pgSQL do backend real; os dados são fictícios (dados.ts).
 * Sem internet (ou com "Simular sem internet" ligado), o fetch falha como
 * falharia de verdade, e a fila de envio do app entra em ação.
 */
import type { PGlite } from '@electric-sql/pglite';
import Dexie, { type Table } from 'dexie';
import preludio from './preludio.sql?raw';
import esquema from '../../supabase/migrations/20260101000000_esquema.sql?raw';
import seed from '../../supabase/seed.sql?raw';
import { atender, ErroPostgrest, lerMetadados, type Executar, type Metadados } from './postgrest';
import { gerarDados } from './dados';
import { estaOffline } from './rede';
import { svgDaFoto } from './ilustracoes';

export const NOME_BANCO_DEMO = 'mostruario-demo';
export const ID_USUARIO_DEMO = '00000000-0000-4000-8000-00000000d3e0';
const VERSAO_DADOS = '4';

// ---------------------------------------------------------------------
// Fotos enviadas na demo (Blob no IndexedDB, URL de objeto na memória)
// ---------------------------------------------------------------------
class BancoFotos extends Dexie {
  fotos!: Table<{ caminho: string; blob: Blob }, string>;
  constructor() {
    super('mostruario-demo-fotos');
    this.version(1).stores({ fotos: 'caminho' });
  }
}
const bancoFotos = new BancoFotos();
const urls = new Map<string, string>();

export function urlFotoDemo(caminho: string): string {
  return urls.get(caminho) ?? svgDaFoto(caminho);
}

async function carregarFotos() {
  for (const f of await bancoFotos.fotos.toArray()) urls.set(f.caminho, URL.createObjectURL(f.blob));
}

// ---------------------------------------------------------------------
// Banco
// ---------------------------------------------------------------------
let pronto: Promise<{ db: PGlite; meta: Metadados; exec: Executar }> | null = null;

export function iniciarServidor(progresso?: (msg: string) => void) {
  pronto ??= (async () => {
    progresso?.('Ligando o Postgres no navegador…');
    const { PGlite } = await import('@electric-sql/pglite');
    const abrir = () => PGlite.create(`idb://${NOME_BANCO_DEMO}`, { relaxedDurability: true });
    let db = await abrir();
    const versao = async () =>
      (await db.query<{ v: string | null }>(`select obj_description(to_regclass('public.configuracoes')::oid, 'pg_class') as v`)).rows[0]?.v ?? null;
    const atual = await versao();
    if (atual && atual !== `demo:${VERSAO_DADOS}`) {
      // Dados de uma versão anterior da demo: recomeça do zero (banco, fotos e cópia local).
      await db.close();
      for (const nome of [`/pglite/${NOME_BANCO_DEMO}`, 'mostruario-demo-fotos', 'mostruario']) await apagarIdb(nome);
      db = await abrir();
    }
    await db.exec(`set timezone to 'UTC'`);
    const exec: Executar = (sql, params) => db.query(sql, params as unknown[]) as Promise<{ rows: Record<string, unknown>[] }>;
    if ((await versao()) !== `demo:${VERSAO_DADOS}`) {
      progresso?.('Criando o banco com o esquema do projeto…');
      await db.exec(preludio);
      await db.exec(esquema);
      await db.exec(seed);
      await db.exec(`comment on table public.configuracoes is 'demo:${VERSAO_DADOS}'`);
      progresso?.('Gerando dados de exemplo…');
      await gerarDados(db);
    }
    await carregarFotos();
    const meta = await lerMetadados(exec);
    return { db, meta, exec };
  })();
  return pronto;
}

// ---------------------------------------------------------------------
// Rotas
// ---------------------------------------------------------------------
const JSON_CAB = { 'Content-Type': 'application/json' };

function b64url(o: unknown) {
  return btoa(unescape(encodeURIComponent(JSON.stringify(o)))).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function sessaoDemo(email: string) {
  const agora = Math.floor(Date.now() / 1000);
  const validade = 60 * 60 * 24 * 365;
  const usuario = {
    id: ID_USUARIO_DEMO,
    aud: 'authenticated',
    role: 'authenticated',
    email,
    app_metadata: { provider: 'email' },
    user_metadata: {},
    created_at: new Date(0).toISOString(),
  };
  const token = `${b64url({ alg: 'none', typ: 'JWT' })}.${b64url({ sub: ID_USUARIO_DEMO, email, role: 'authenticated', aud: 'authenticated', exp: agora + validade, iat: agora })}.demo`;
  return {
    access_token: token,
    token_type: 'bearer',
    expires_in: validade,
    expires_at: agora + validade,
    refresh_token: 'demo',
    user: usuario,
  };
}

async function atenderAuth(caminho: string, req: Request): Promise<Response> {
  if (caminho.startsWith('token')) {
    let email = 'demo@exemplo.com';
    try {
      const corpo = await req.clone().json();
      if (corpo?.email) email = String(corpo.email);
    } catch {
      /* refresh_token */
    }
    return new Response(JSON.stringify(sessaoDemo(email)), { status: 200, headers: JSON_CAB });
  }
  if (caminho.startsWith('user')) return new Response(JSON.stringify(sessaoDemo('demo@exemplo.com').user), { status: 200, headers: JSON_CAB });
  if (caminho.startsWith('logout')) return new Response(null, { status: 204 });
  return new Response(JSON.stringify({ msg: 'Indisponível na demonstração' }), { status: 400, headers: JSON_CAB });
}

async function atenderStorage(caminho: string, req: Request): Promise<Response> {
  // object/<bucket>/<caminho>  (upload)   |   object/<bucket>  (DELETE com { prefixes })
  const partes = caminho.split('/');
  if (partes[0] !== 'object') return new Response('{}', { status: 404, headers: JSON_CAB });
  if (req.method === 'DELETE') {
    const corpo = (await req.json()) as { prefixes?: string[] };
    for (const c of corpo.prefixes ?? []) {
      await bancoFotos.fotos.delete(c);
      const u = urls.get(c);
      if (u) URL.revokeObjectURL(u);
      urls.delete(c);
    }
    return new Response('[]', { status: 200, headers: JSON_CAB });
  }
  const bucket = partes[1];
  const arquivo = decodeURIComponent(partes.slice(2).join('/'));
  let blob: Blob;
  const tipo = req.headers.get('content-type') ?? '';
  if (tipo.includes('multipart/form-data')) {
    const form = await req.formData();
    const item = [...form.values()].find((v) => v instanceof Blob) as Blob | undefined;
    blob = item ?? new Blob();
  } else blob = await req.blob();
  await bancoFotos.fotos.put({ caminho: arquivo, blob });
  const antiga = urls.get(arquivo);
  if (antiga) URL.revokeObjectURL(antiga);
  urls.set(arquivo, URL.createObjectURL(blob));
  return new Response(JSON.stringify({ Key: `${bucket}/${arquivo}`, Id: crypto.randomUUID() }), { status: 200, headers: JSON_CAB });
}

function erroJson(e: unknown): Response {
  if (e instanceof ErroPostgrest)
    return new Response(JSON.stringify({ code: e.code, message: e.message, details: e.details, hint: e.hint }), {
      status: e.status,
      headers: JSON_CAB,
    });
  const pg = e as { code?: string; message?: string; detail?: string; hint?: string };
  const status = pg.code === '42501' ? 403 : pg.code === '23505' ? 409 : pg.code === '42P01' ? 404 : 400;
  return new Response(
    JSON.stringify({ code: pg.code ?? 'XX000', message: pg.message ?? String(e), details: pg.detail ?? null, hint: pg.hint ?? null }),
    { status, headers: JSON_CAB },
  );
}

const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** O fetch que o supabase-js usa na demo. */
export async function fetchDemo(entrada: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const req = new Request(entrada, init);
  const url = new URL(req.url);
  await espera(60 + Math.random() * 90); // um pouco de "rede"
  if (estaOffline()) throw new TypeError('Failed to fetch');

  const [, area, , ...resto] = url.pathname.split('/'); // "", "rest", "v1", ...
  const caminho = resto.join('/');
  try {
    if (area === 'auth') return await atenderAuth(caminho, req);
    if (area === 'functions')
      return new Response(
        JSON.stringify({ error: 'Indisponível na demonstração: esta função roda no servidor (Supabase Edge Functions).' }),
        { status: 503, headers: JSON_CAB },
      );
    const { meta, exec } = await iniciarServidor();
    if (area === 'storage') return await atenderStorage(caminho, req);
    if (area !== 'rest') return new Response('{}', { status: 404, headers: JSON_CAB });

    const texto = req.method === 'GET' || req.method === 'HEAD' ? '' : await req.text();
    const r = await atender(exec, meta, {
      metodo: req.method,
      caminho,
      busca: url.searchParams,
      cabecalhos: req.headers,
      corpo: texto ? JSON.parse(texto) : undefined,
    });
    return new Response(r.status === 204 || req.method === 'HEAD' ? null : r.corpo, { status: r.status, headers: r.cabecalhos });
  } catch (e) {
    return erroJson(e);
  }
}

function apagarIdb(nome: string) {
  return new Promise<void>((resolve) => {
    const r = indexedDB.deleteDatabase(nome);
    r.onsuccess = r.onerror = r.onblocked = () => resolve();
  });
}

/** Apaga tudo o que a demo guardou no aparelho (banco, fotos, fila e cópia local). */
export async function apagarDadosDemo(): Promise<void> {
  try {
    const atual = await pronto?.catch(() => null);
    await atual?.db.close();
  } catch {
    /* segue */
  }
  pronto = null;
  for (const nome of [`/pglite/${NOME_BANCO_DEMO}`, 'mostruario-demo-fotos', 'mostruario']) await apagarIdb(nome);
  for (const k of Object.keys(localStorage)) if (k.startsWith('mostruario:') || k.startsWith('sb-')) localStorage.removeItem(k);
}
