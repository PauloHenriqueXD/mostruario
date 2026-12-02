import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { Session } from '@supabase/supabase-js';
import { chaveSessaoLocal, supabase } from '../lib/supabase';

/** Sessão guardada no aparelho (usada quando não há rede para renovar o token). */
function sessaoGuardada(): Session | null {
  try {
    const bruto = localStorage.getItem(chaveSessaoLocal);
    const s = bruto ? (JSON.parse(bruto) as Session) : null;
    return s?.user ? s : null;
  } catch {
    return null;
  }
}

const CHAVE_AUTORIZACAO = 'mostruario:autorizacao';

interface EstadoSessao {
  carregando: boolean;
  sessao: Session | null;
  /** null enquanto verifica; false = logado, mas fora da lista de usuários autorizados. */
  autorizado: boolean | null;
  nome: string | null;
  /** Pode gerenciar usuários. */
  admin: boolean;
  sair: () => Promise<void>;
}

const Contexto = createContext<EstadoSessao | null>(null);

export function ProvedorSessao({ children }: { children: ReactNode }) {
  const [carregando, setCarregando] = useState(true);
  const [sessao, setSessao] = useState<Session | null>(null);
  const [autorizado, setAutorizado] = useState<boolean | null>(null);
  const [nome, setNome] = useState<string | null>(null);
  const [admin, setAdmin] = useState(false);

  useEffect(() => {
    supabase.auth.getSession().then(({ data, error }) => {
      // Sem rede, o token vencido não renova e o getSession devolve null,
      // mas a sessão continua guardada: dá para seguir usando offline.
      const semRede = !navigator.onLine || (error && /fetch|load failed|network/i.test(error.message));
      setSessao(data.session ?? (semRede ? sessaoGuardada() : null));
      setCarregando(false);
    });
    const aoVoltarRede = () => {
      void supabase.auth.getSession().then(({ data }) => data.session && setSessao(data.session));
    };
    window.addEventListener('online', aoVoltarRede);
    const { data } = supabase.auth.onAuthStateChange((evento, nova) => {
      // O evento inicial sem sessão é tratado pelo getSession acima (que cobre o modo offline).
      if (evento === 'INITIAL_SESSION' && !nova) return;
      setSessao(nova);
    });
    return () => {
      data.subscription.unsubscribe();
      window.removeEventListener('online', aoVoltarRede);
    };
  }, []);

  const userId = sessao?.user.id;
  useEffect(() => {
    if (!userId) {
      setAutorizado(null);
      setNome(null);
      setAdmin(false);
      return;
    }
    let ativo = true;
    supabase
      .from('usuarios_autorizados')
      .select('*')
      .eq('user_id', userId)
      .maybeSingle()
      .then(({ data, error }) => {
        if (!ativo) return;
        if (error) {
          // Sem rede: usa a última autorização confirmada neste aparelho.
          const guardada = lerAutorizacao(userId);
          setAutorizado(guardada !== null);
          setNome(guardada?.nome ?? null);
          setAdmin(guardada?.admin === true);
          return;
        }
        setAutorizado(!!data);
        setNome(data?.nome ?? null);
        setAdmin(data?.admin === true);
        if (data) localStorage.setItem(CHAVE_AUTORIZACAO, JSON.stringify({ userId, nome: data.nome, admin: data.admin === true }));
        else localStorage.removeItem(CHAVE_AUTORIZACAO);
      });
    return () => {
      ativo = false;
    };
  }, [userId]);

  const sair = async () => {
    localStorage.removeItem(CHAVE_AUTORIZACAO);
    await supabase.auth.signOut({ scope: 'local' });
    setSessao(null);
  };

  return <Contexto.Provider value={{ carregando, sessao, autorizado, nome, admin, sair }}>{children}</Contexto.Provider>;
}

function lerAutorizacao(userId: string): { nome: string; admin: boolean } | null {
  try {
    const a = JSON.parse(localStorage.getItem(CHAVE_AUTORIZACAO) ?? 'null');
    return a?.userId === userId ? a : null;
  } catch {
    return null;
  }
}

export function useSessao(): EstadoSessao {
  const ctx = useContext(Contexto);
  if (!ctx) throw new Error('useSessao fora do ProvedorSessao');
  return ctx;
}
