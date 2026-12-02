// Edge Function: administração de usuários (criar, senha, bloquear, permissões).
// Só atende quem está em usuarios_autorizados com admin = true.
// A chave de serviço fica no servidor do Supabase e nunca vai para o navegador.
//
// Publicar: veja docs/supabase.md (seção "Tela de usuários").

import { createClient } from 'npm:@supabase/supabase-js@2';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const BLOQUEIO = '876000h'; // ~100 anos

function resposta(corpo: unknown, status = 200) {
  return new Response(JSON.stringify(corpo), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
}

function erro(mensagem: string, status = 400) {
  return resposta({ erro: mensagem }, status);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return erro('Use POST.', 405);

  const url = Deno.env.get('SUPABASE_URL');
  const chaveServico = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !chaveServico) return erro('Função sem configuração do Supabase.', 500);
  const admin = createClient(url, chaveServico, { auth: { persistSession: false, autoRefreshToken: false } });

  // Quem está chamando?
  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  const { data: quem, error: erroQuem } = await admin.auth.getUser(token);
  if (erroQuem || !quem.user) return erro('Sessão inválida. Entre de novo.', 401);
  const chamador = quem.user.id;

  const { data: perfil } = await admin.from('usuarios_autorizados').select('admin').eq('user_id', chamador).maybeSingle();
  if (!perfil?.admin) return erro('Apenas administradores podem gerenciar usuários.', 403);

  let corpo: Record<string, unknown>;
  try {
    corpo = await req.json();
  } catch {
    return erro('Corpo inválido.');
  }
  const acao = String(corpo.acao ?? '');
  const userId = typeof corpo.user_id === 'string' ? corpo.user_id : '';

  switch (acao) {
    case 'listar': {
      const { data, error } = await admin.auth.admin.listUsers({ page: 1, perPage: 500 });
      if (error) return erro(error.message, 500);
      const { data: autorizados } = await admin.from('usuarios_autorizados').select('user_id, nome, admin');
      const mapa = new Map((autorizados ?? []).map((a) => [a.user_id, a]));
      const agora = Date.now();
      const usuarios = data.users
        .map((u) => {
          const a = mapa.get(u.id);
          return {
            id: u.id,
            email: u.email,
            nome: a?.nome ?? (u.user_metadata?.nome as string | undefined) ?? null,
            autorizado: !!a,
            admin: !!a?.admin,
            bloqueado: !!u.banned_until && Date.parse(u.banned_until) > agora,
            ultimo_acesso: u.last_sign_in_at ?? null,
            criado_em: u.created_at,
            eu: u.id === chamador,
          };
        })
        .sort((x, y) => (x.nome ?? x.email ?? '').localeCompare(y.nome ?? y.email ?? ''));
      return resposta({ usuarios });
    }

    case 'criar': {
      const email = String(corpo.email ?? '').trim().toLowerCase();
      const senha = String(corpo.senha ?? '');
      const nome = String(corpo.nome ?? '').trim();
      if (!email.includes('@')) return erro('Informe um e-mail válido.');
      if (senha.length < 8) return erro('A senha precisa ter pelo menos 8 caracteres.');
      if (!nome) return erro('Informe o nome.');
      const { data, error } = await admin.auth.admin.createUser({
        email,
        password: senha,
        email_confirm: true,
        user_metadata: { nome },
      });
      if (error) return erro(error.message.includes('already') ? 'Já existe um usuário com esse e-mail.' : error.message);
      const ins = await admin
        .from('usuarios_autorizados')
        .insert({ user_id: data.user.id, nome, admin: corpo.admin === true });
      if (ins.error) return erro(ins.error.message, 500);
      return resposta({ ok: true, id: data.user.id });
    }

    case 'senha': {
      const senha = String(corpo.senha ?? '');
      if (!userId) return erro('Usuário não informado.');
      if (senha.length < 8) return erro('A senha precisa ter pelo menos 8 caracteres.');
      const { error } = await admin.auth.admin.updateUserById(userId, { password: senha });
      if (error) return erro(error.message);
      return resposta({ ok: true });
    }

    case 'bloquear': {
      if (!userId) return erro('Usuário não informado.');
      if (userId === chamador) return erro('Você não pode bloquear o próprio usuário.');
      const bloquear = corpo.bloqueado === true;
      const { error } = await admin.auth.admin.updateUserById(userId, { ban_duration: bloquear ? BLOQUEIO : 'none' });
      if (error) return erro(error.message);
      return resposta({ ok: true });
    }

    case 'permissoes': {
      if (!userId) return erro('Usuário não informado.');
      const autorizado = corpo.autorizado === true;
      const ehAdmin = corpo.admin === true;
      if (userId === chamador && (!autorizado || !ehAdmin)) {
        return erro('Você não pode tirar o próprio acesso de administrador.');
      }
      if (!autorizado) {
        const { error } = await admin.from('usuarios_autorizados').delete().eq('user_id', userId);
        if (error) return erro(error.message, 500);
        return resposta({ ok: true });
      }
      const nome = String(corpo.nome ?? '').trim();
      const { data: alvo } = await admin.auth.admin.getUserById(userId);
      const { error } = await admin.from('usuarios_autorizados').upsert(
        { user_id: userId, nome: nome || (alvo.user?.user_metadata?.nome as string) || alvo.user?.email || 'Usuário', admin: ehAdmin },
        { onConflict: 'user_id' },
      );
      if (error) return erro(error.message, 500);
      return resposta({ ok: true });
    }

    default:
      return erro('Ação desconhecida.');
  }
});
