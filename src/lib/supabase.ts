import { createClient } from '@supabase/supabase-js';
import { MODO_DEMO } from '../demo/modo';

/**
 * Cliente do Supabase. Na demo, o mesmo cliente conversa com o "servidor"
 * que roda no navegador (src/demo/servidor.ts) por um fetch próprio, então o
 * resto do app não sabe a diferença.
 */
const url = MODO_DEMO ? 'https://demo.mostruario.invalid' : import.meta.env.VITE_SUPABASE_URL;
const chave = MODO_DEMO ? 'demo' : import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

if (!url || !chave) {
  throw new Error('Configure VITE_SUPABASE_URL e VITE_SUPABASE_PUBLISHABLE_KEY no arquivo .env.local (ou rode a demo: npm run dev:demo)');
}

const fetchDemo: typeof fetch = async (entrada, init) => (await import('../demo/servidor')).fetchDemo(entrada, init);

export const supabase = createClient(url, chave, MODO_DEMO ? { global: { fetch: fetchDemo } } : undefined);

/** Onde o supabase-js guarda a sessão no localStorage. */
export const chaveSessaoLocal = `sb-${new URL(url).hostname.split('.')[0]}-auth-token`;

export const BUCKET_FOTOS = 'fotos-pecas';

let urlFotoDemo: ((caminho: string) => string) | null = null;
/** Chamado pelo boot da demo, depois de carregar as fotos guardadas no aparelho. */
export function usarFotosDemo(f: (caminho: string) => string) {
  urlFotoDemo = f;
}

export function urlFoto(caminho: string): string {
  if (urlFotoDemo) return urlFotoDemo(caminho);
  return supabase.storage.from(BUCKET_FOTOS).getPublicUrl(caminho).data.publicUrl;
}

/** Mensagem amigável para erros do Supabase/PostgREST. */
export function mensagemErro(erro: unknown): string {
  const e = erro as { code?: string; message?: string } | null;
  if (!e) return 'Erro desconhecido.';
  if (e.code === '23505') return 'Já existe um registro com esse valor (código repetido?).';
  if (e.code === '42501') return 'Sem permissão. Confira se o seu usuário está autorizado.';
  if (e.message === 'Invalid login credentials') return 'E-mail ou senha incorretos.';
  return e.message ?? 'Erro desconhecido.';
}
