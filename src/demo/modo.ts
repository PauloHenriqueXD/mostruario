/**
 * Modo demonstração: sem Supabase, tudo roda no navegador (PGlite + dados
 * fictícios). Liga com VITE_DEMO=true (npm run dev:demo / build:demo) ou
 * automaticamente quando não há VITE_SUPABASE_URL configurada.
 */
export const MODO_DEMO = import.meta.env.VITE_DEMO === 'true' || !import.meta.env.VITE_SUPABASE_URL;
