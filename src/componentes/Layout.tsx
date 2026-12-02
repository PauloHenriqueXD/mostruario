import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { useSessao } from '../auth/Sessao';
import { StatusSinc } from './StatusSinc';
import { Marca } from './Marca';
import { FaixaDemo } from './FaixaDemo';
import { MODO_DEMO } from '../demo/modo';

export function Layout() {
  const { nome, sessao, admin, sair } = useSessao();
  const location = useLocation();
  return (
    <div className="app">
      {MODO_DEMO && <FaixaDemo />}
      <header className="topo">
        <NavLink to="/vender" className="topo-logo">
          <Marca />
        </NavLink>
        <nav className="topo-nav">
          <NavLink to="/vender">Vender</NavLink>
          <NavLink to="/receber" className={({ isActive }) => (isActive || location.pathname === '/cobrar' ? 'active' : '')}>
            Receber
          </NavLink>
          <NavLink to="/clientes">Clientes</NavLink>
          <NavLink to="/vendas">Vendas</NavLink>
          <NavLink to="/cartao">Cartão</NavLink>
          <NavLink to="/contas">Contas</NavLink>
          <NavLink to="/pecas">Peças</NavLink>
          <NavLink to="/catalogo">Catálogo</NavLink>
          <NavLink to="/relatorios">Relatórios</NavLink>
          <NavLink to="/correcoes">Correções</NavLink>
          <NavLink to="/configuracoes">Ajustes</NavLink>
          <NavLink to="/exportar" className="so-pc">
            Exportar
          </NavLink>
          {admin && <NavLink to="/usuarios">Usuários</NavLink>}
        </nav>
        <StatusSinc />
        <div className="topo-usuario">
          <span>{nome ?? sessao?.user.email}</span>
          <button className="botao discreto" onClick={sair}>
            Sair
          </button>
        </div>
      </header>
      <main className="conteudo">
        <Outlet />
      </main>
    </div>
  );
}
