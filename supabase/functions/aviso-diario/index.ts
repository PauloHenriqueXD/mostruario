// Edge Function: notificação diária no celular (Web Push / VAPID).
//
// Duas formas de chamar:
//  1. Agendada (pg_cron, todo dia de manhã): cabeçalho `x-aviso-segredo` igual ao
//     secret AVISO_SEGREDO. Calcula resumo_do_dia() e, se houver algo, manda
//     para todos os aparelhos assinados. Sem nada pendente, não manda.
//  2. Teste pelo app (Ajustes > "Mandar um teste"): com a sessão de um usuário
//     autorizado. Manda o resumo (ou um aviso de teste) só para os aparelhos dele.
//
// Secrets (Supabase > Edge Functions > Secrets):
//   VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, AVISO_SEGREDO
// SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY já existem em toda Edge Function.
//
// Publicar: veja docs/supabase.md (seção "Aviso diário").

import { createClient } from 'npm:@supabase/supabase-js@2';
import webpush from 'npm:web-push@3.6.7';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-aviso-segredo',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function resposta(corpo: unknown, status = 200) {
  return new Response(JSON.stringify(corpo), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
}

const moeda = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

interface Resumo {
  vencem_hoje: { qtd: number; valor: number };
  cobrar: { qtd: number; atraso: number };
  cartao_amanha: number;
  contas_semana: { qtd: number; valor: number; atrasadas: number };
}

function plural(n: number, um: string, varios: string) {
  return `${n} ${n === 1 ? um : varios}`;
}

/** Texto da notificação; null quando não há nada para avisar. */
function montarTexto(r: Resumo): string | null {
  const linhas: string[] = [];
  if (r.vencem_hoje.qtd > 0)
    linhas.push(`Vence hoje: ${plural(r.vencem_hoje.qtd, 'parcela', 'parcelas')} (${moeda.format(Number(r.vencem_hoje.valor))})`);
  if (r.cobrar.qtd > 0)
    linhas.push(
      `Cobrar: ${plural(r.cobrar.qtd, 'cliente', 'clientes')}${r.cobrar.atraso > 0 ? `, ${r.cobrar.atraso} em atraso` : ''}`,
    );
  if (Number(r.cartao_amanha) > 0) linhas.push(`Cartão amanhã: ${moeda.format(Number(r.cartao_amanha))}`);
  if (r.contas_semana.qtd > 0)
    linhas.push(
      `Contas na semana: ${r.contas_semana.qtd} (${moeda.format(Number(r.contas_semana.valor))})` +
        (r.contas_semana.atrasadas > 0 ? `, ${r.contas_semana.atrasadas} atrasada${r.contas_semana.atrasadas > 1 ? 's' : ''}` : ''),
    );
  return linhas.length ? linhas.join('\n') : null;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return resposta({ erro: 'Use POST.' }, 405);

  const url = Deno.env.get('SUPABASE_URL');
  const chaveServico = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const vapidPub = Deno.env.get('VAPID_PUBLIC_KEY');
  const vapidPriv = Deno.env.get('VAPID_PRIVATE_KEY');
  const segredo = Deno.env.get('AVISO_SEGREDO');
  if (!url || !chaveServico) return resposta({ erro: 'Função sem configuração do Supabase.' }, 500);
  if (!vapidPub || !vapidPriv) return resposta({ erro: 'Faltam os secrets VAPID_PUBLIC_KEY e VAPID_PRIVATE_KEY.' }, 500);
  const admin = createClient(url, chaveServico, { auth: { persistSession: false, autoRefreshToken: false } });

  // Quem chamou: o agendamento (segredo) ou um usuário autorizado (teste).
  let somenteUsuario: string | null = null;
  const segredoRecebido = req.headers.get('x-aviso-segredo');
  if (segredo && segredoRecebido && segredoRecebido === segredo) {
    somenteUsuario = null;
  } else {
    const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
    const { data: quem } = await admin.auth.getUser(token);
    if (!quem?.user) return resposta({ erro: 'Não autorizado.' }, 401);
    const { data: ok } = await admin.from('usuarios_autorizados').select('user_id').eq('user_id', quem.user.id).maybeSingle();
    if (!ok) return resposta({ erro: 'Não autorizado.' }, 403);
    somenteUsuario = quem.user.id;
  }

  const { data: resumo, error: erroResumo } = await admin.rpc('resumo_do_dia');
  if (erroResumo) return resposta({ erro: `resumo_do_dia: ${erroResumo.message}` }, 500);
  let texto = montarTexto(resumo as Resumo);
  if (!texto) {
    if (!somenteUsuario) return resposta({ enviado: 0, motivo: 'Nada para avisar hoje.' });
    texto = 'Tudo certo por hoje: nada vence, ninguém para cobrar. (Teste)';
  }

  let consulta = admin.from('push_assinaturas').select('id, endpoint, p256dh, auth, falhas').eq('ativo', true);
  if (somenteUsuario) consulta = consulta.eq('user_id', somenteUsuario);
  const { data: assinaturas, error: erroAss } = await consulta;
  if (erroAss) return resposta({ erro: erroAss.message }, 500);

  webpush.setVapidDetails(Deno.env.get('VAPID_SUBJECT') ?? 'mailto:contato@exemplo.com', vapidPub, vapidPriv);
  const carga = JSON.stringify({ titulo: 'Mostruário · resumo do dia', corpo: texto, url: '/' });

  let enviados = 0;
  const falhas: string[] = [];
  for (const a of assinaturas ?? []) {
    try {
      await webpush.sendNotification({ endpoint: a.endpoint, keys: { p256dh: a.p256dh, auth: a.auth } }, carga, {
        TTL: 60 * 60 * 12,
        urgency: 'normal',
      });
      enviados++;
      await admin.from('push_assinaturas').update({ ultimo_envio: new Date().toISOString(), falhas: 0 }).eq('id', a.id);
    } catch (e) {
      const status = (e as { statusCode?: number }).statusCode;
      falhas.push(String(status ?? (e as Error).message));
      // 404/410: o aparelho cancelou a assinatura (app removido, permissão retirada).
      const expirada = status === 404 || status === 410;
      await admin
        .from('push_assinaturas')
        .update({ falhas: (a.falhas ?? 0) + 1, ativo: expirada ? false : (a.falhas ?? 0) + 1 < 5 })
        .eq('id', a.id);
    }
  }

  return resposta({ enviado: enviados, falhas, texto });
});
