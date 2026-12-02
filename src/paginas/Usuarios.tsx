import { useEffect, useState, type FormEvent } from 'react';
import { useConfirmacao } from '../componentes/Confirmacao';
import { supabase } from '../lib/supabase';

interface Usuario {
  id: string;
  email: string | null;
  nome: string | null;
  autorizado: boolean;
  admin: boolean;
  bloqueado: boolean;
  ultimo_acesso: string | null;
  criado_em: string;
  eu: boolean;
}

/** Chama a Edge Function admin-usuarios e devolve o JSON (ou lança erro legível). */
async function chamar<T>(corpo: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke('admin-usuarios', { body: corpo });
  if (error) {
    const ctx = (error as { context?: Response }).context;
    let mensagem: string | undefined;
    if (ctx && typeof ctx.json === 'function') {
      try {
        mensagem = (await ctx.json())?.erro;
      } catch {
        /* resposta sem JSON */
      }
    }
    if (mensagem) throw new Error(mensagem);
    if (error.name === 'FunctionsFetchError' || /404|not found/i.test(error.message)) {
      throw new Error('A função "admin-usuarios" ainda não foi publicada no Supabase (veja docs/supabase.md).');
    }
    throw new Error(error.message);
  }
  return data as T;
}

function quando(iso: string | null): string {
  if (!iso) return 'nunca';
  return new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
}

export function Usuarios() {
  const [usuarios, setUsuarios] = useState<Usuario[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [novo, setNovo] = useState({ nome: '', email: '', senha: '', admin: false });
  const [salvando, setSalvando] = useState(false);
  const [trocandoSenha, setTrocandoSenha] = useState<string | null>(null);
  const [novaSenha, setNovaSenha] = useState('');
  const [confirmar, dialogo] = useConfirmacao();

  async function carregar() {
    setCarregando(true);
    try {
      const r = await chamar<{ usuarios: Usuario[] }>({ acao: 'listar' });
      setUsuarios(r.usuarios);
      setErro(null);
    } catch (e) {
      setErro((e as Error).message);
    } finally {
      setCarregando(false);
    }
  }

  useEffect(() => {
    carregar();
  }, []);

  async function executar(corpo: Record<string, unknown>, sucesso: string) {
    setErro(null);
    setStatus(null);
    try {
      await chamar(corpo);
      setStatus(sucesso);
      await carregar();
      return true;
    } catch (e) {
      setErro((e as Error).message);
      return false;
    }
  }

  async function criar(e: FormEvent) {
    e.preventDefault();
    setSalvando(true);
    const ok = await executar({ acao: 'criar', ...novo }, `Usuário ${novo.email} criado. Passe a senha para a pessoa.`);
    setSalvando(false);
    if (ok) setNovo({ nome: '', email: '', senha: '', admin: false });
  }

  async function salvarSenha(u: Usuario) {
    const ok = await executar({ acao: 'senha', user_id: u.id, senha: novaSenha }, `Senha de ${u.email} alterada.`);
    if (ok) {
      setTrocandoSenha(null);
      setNovaSenha('');
    }
  }

  async function alternarBloqueio(u: Usuario) {
    const pergunta = u.bloqueado
      ? `Desbloquear ${u.email}? A pessoa volta a conseguir entrar.`
      : `Bloquear ${u.email}? A pessoa não consegue mais entrar até ser desbloqueada.`;
    if (!(await confirmar(pergunta, { confirmar: u.bloqueado ? 'Desbloquear' : 'Bloquear', perigo: !u.bloqueado }))) return;
    await executar({ acao: 'bloquear', user_id: u.id, bloqueado: !u.bloqueado }, u.bloqueado ? 'Usuário desbloqueado.' : 'Usuário bloqueado.');
  }

  async function mudarPermissao(u: Usuario, autorizado: boolean, admin: boolean) {
    await executar({ acao: 'permissoes', user_id: u.id, nome: u.nome, autorizado, admin }, 'Permissões atualizadas.');
  }

  return (
    <section>
      {dialogo}
      <div className="cabecalho-pagina">
        <h1>Usuários</h1>
      </div>

      {erro && <p className="erro">{erro}</p>}
      {status && <p className="status">{status}</p>}

      <div className="colunas">
        <div className="cartao">
          <h2>Quem acessa o sistema</h2>
          {carregando ? (
            <p className="discreto">Carregando…</p>
          ) : (
            <ul className="lista-usuarios">
              {usuarios.map((u) => (
                <li key={u.id} className={u.bloqueado ? 'bloqueado' : ''}>
                  <div className="usuario-cabeca">
                    <div>
                      <strong>{u.nome ?? '—'}</strong> {u.eu && <span className="discreto">(você)</span>}
                      <div className="discreto">{u.email}</div>
                      <div className="discreto pequeno">Último acesso: {quando(u.ultimo_acesso)}</div>
                    </div>
                    <div className="selos">
                      {u.admin && <span className="selo">Administrador</span>}
                      {!u.autorizado && <span className="selo-inativa">Sem acesso</span>}
                      {u.bloqueado && <span className="selo-inativa">Bloqueado</span>}
                    </div>
                  </div>

                  {!u.eu && (
                    <div className="usuario-acoes">
                      <label className="marcar">
                        <input
                          type="checkbox"
                          checked={u.autorizado}
                          onChange={(e) => mudarPermissao(u, e.target.checked, e.target.checked && u.admin)}
                        />
                        Acesso aos dados
                      </label>
                      <label className="marcar">
                        <input
                          type="checkbox"
                          checked={u.admin}
                          disabled={!u.autorizado}
                          onChange={(e) => mudarPermissao(u, true, e.target.checked)}
                        />
                        Administrador
                      </label>
                      <button type="button" className={`botao mini${u.bloqueado ? '' : ' perigo'}`} onClick={() => alternarBloqueio(u)}>
                        {u.bloqueado ? 'Desbloquear' : 'Bloquear'}
                      </button>
                    </div>
                  )}

                  {trocandoSenha === u.id ? (
                    <div className="usuario-senha">
                      <input
                        type="text"
                        autoComplete="new-password"
                        placeholder="Nova senha (mín. 8 caracteres)"
                        value={novaSenha}
                        onChange={(e) => setNovaSenha(e.target.value)}
                      />
                      <button type="button" className="botao mini" onClick={() => salvarSenha(u)}>
                        Salvar
                      </button>
                      <button type="button" className="botao mini discreto" onClick={() => setTrocandoSenha(null)}>
                        Cancelar
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="botao mini discreto"
                      onClick={() => {
                        setTrocandoSenha(u.id);
                        setNovaSenha('');
                      }}
                    >
                      Trocar senha
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>

        <form className="cartao" onSubmit={criar}>
          <h2>Novo usuário</h2>
          <div className="grade-campos uma-coluna">
            <label>
              Nome
              <input value={novo.nome} onChange={(e) => setNovo({ ...novo, nome: e.target.value })} required />
            </label>
            <label>
              E-mail
              <input type="email" value={novo.email} onChange={(e) => setNovo({ ...novo, email: e.target.value })} required />
            </label>
            <label>
              Senha inicial
              <input
                type="text"
                autoComplete="new-password"
                minLength={8}
                value={novo.senha}
                onChange={(e) => setNovo({ ...novo, senha: e.target.value })}
                required
              />
              <small className="discreto">Mínimo 8 caracteres. A pessoa pode trocar depois.</small>
            </label>
            <label className="marcar">
              <input type="checkbox" checked={novo.admin} onChange={(e) => setNovo({ ...novo, admin: e.target.checked })} />
              Administrador (pode gerenciar usuários)
            </label>
          </div>
          <div className="acoes">
            <button className="botao primario" disabled={salvando}>
              {salvando ? 'Criando…' : 'Criar usuário'}
            </button>
          </div>
        </form>
      </div>
    </section>
  );
}
