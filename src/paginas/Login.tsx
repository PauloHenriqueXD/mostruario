import { useState, type FormEvent } from 'react';
import { Marca } from '../componentes/Marca';
import { MODO_DEMO } from '../demo/modo';
import { mensagemErro, supabase } from '../lib/supabase';

export function Login() {
  const [email, setEmail] = useState(MODO_DEMO ? 'demo@exemplo.com' : '');
  const [senha, setSenha] = useState(MODO_DEMO ? 'demo' : '');
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);

  async function entrar(e: FormEvent) {
    e.preventDefault();
    setErro(null);
    setEnviando(true);
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password: senha });
    setEnviando(false);
    if (error) setErro(mensagemErro(error));
  }

  return (
    <div className="tela-login">
      <div className="login-logo">
        <Marca grande />
      </div>
      {MODO_DEMO && (
        <p className="dica-demo discreto">
          Demonstração: qualquer e-mail e senha entram. Os dados são fictícios e ficam só neste navegador.
        </p>
      )}
      <form className="cartao login" onSubmit={entrar}>
        <label>
          E-mail
          <input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </label>
        <label>
          Senha
          <input
            type="password"
            autoComplete="current-password"
            value={senha}
            onChange={(e) => setSenha(e.target.value)}
            required
          />
        </label>
        {erro && <p className="erro">{erro}</p>}
        <button className="botao primario" disabled={enviando}>
          {enviando ? 'Entrando…' : 'Entrar'}
        </button>
      </form>
    </div>
  );
}
