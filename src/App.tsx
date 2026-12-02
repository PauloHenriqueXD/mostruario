import { useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { ProvedorSessao, useSessao } from './auth/Sessao';
import { Layout } from './componentes/Layout';
import { ClienteDetalhe } from './paginas/ClienteDetalhe';
import { Cartao } from './paginas/Cartao';
import { Catalogo } from './paginas/Catalogo';
import { CobrarHoje } from './paginas/CobrarHoje';
import { Configuracoes } from './paginas/Configuracoes';
import { ContaDetalhe } from './paginas/ContaDetalhe';
import { ContaForm } from './paginas/ContaForm';
import { Contas } from './paginas/Contas';
import { Correcoes } from './paginas/Correcoes';
import { CorrigirParcelas } from './paginas/CorrigirParcelas';
import { EstoqueLote } from './paginas/EstoqueLote';
import { HistoricoAjustes } from './paginas/HistoricoAjustes';
import { Relatorios } from './paginas/Relatorios';
import { Fornecedor } from './paginas/Fornecedor';
import { QuemDeve } from './paginas/QuemDeve';
import { CatalogoPublico } from './paginas/CatalogoPublico';
import { Clientes } from './paginas/Clientes';
import { DefinirSaldo } from './paginas/DefinirSaldo';
import { Exportar } from './paginas/Exportar';
import { PagamentoDetalhe } from './paginas/PagamentoDetalhe';
import { Receber } from './paginas/Receber';
import { Login } from './paginas/Login';
import { PecaForm } from './paginas/PecaForm';
import { Pecas } from './paginas/Pecas';
import { Usuarios } from './paginas/Usuarios';
import { VendaDetalhe } from './paginas/VendaDetalhe';
import { Vendas } from './paginas/Vendas';
import { Vender } from './paginas/Vender';
import { Importar } from './paginas/Importar';
import { MODO_DEMO } from './demo/modo';
import { pedirArmazenamentoPersistente } from './lib/local';
import { renovarAssinatura } from './lib/notificacoes';
import { iniciarSincronizacao } from './lib/sincronizacao';

/** Liga a sincronização com o Supabase enquanto há usuário autorizado. */
function Sincronizacao() {
  useEffect(() => {
    void pedirArmazenamentoPersistente();
    if (!MODO_DEMO) void renovarAssinatura();
    return iniciarSincronizacao();
  }, []);
  return null;
}

/** Na demo não há servidor de autenticação: a tela de usuários só explica. */
function UsuariosDemo() {
  return (
    <section className="venda">
      <div className="cabecalho-pagina">
        <h1>Usuários</h1>
      </div>
      <p className="aviso-offline">
        Indisponível na demonstração. Criar usuários, trocar senha e bloquear acesso passam pela Edge Function admin-usuarios (com a
        chave de serviço do Supabase, que nunca vai para o navegador). O código está em supabase/functions/admin-usuarios.
      </p>
    </section>
  );
}

function Rotas() {
  const { carregando, sessao, autorizado, admin, sair } = useSessao();

  if (carregando || (sessao && autorizado === null)) {
    return <div className="tela-centro">Carregando…</div>;
  }
  if (!sessao) return <Login />;
  if (!autorizado) {
    return (
      <div className="tela-centro">
        <div className="cartao aviso">
          <p>
            O usuário <strong>{sessao.user.email}</strong> entrou, mas ainda não tem acesso ao sistema.
          </p>
          <p className="discreto">Peça para incluir este usuário na tabela de usuários autorizados.</p>
          <button className="botao" onClick={sair}>
            Sair
          </button>
        </div>
      </div>
    );
  }

  return (
    <>
    <Sincronizacao />
    <Routes>
      <Route element={<Layout />}>
        <Route path="/vender" element={<Vender />} />
        <Route path="/vendas" element={<Vendas />} />
        <Route path="/vendas/:id" element={<VendaDetalhe />} />
        <Route path="/clientes" element={<Clientes />} />
        <Route path="/clientes/:id" element={<ClienteDetalhe />} />
        <Route path="/clientes/:id/receber" element={<Receber />} />
        <Route path="/clientes/:id/saldo" element={<DefinirSaldo />} />
        <Route path="/clientes/:id/corrigir" element={<CorrigirParcelas />} />
        <Route path="/pagamentos/:id" element={<PagamentoDetalhe />} />
        <Route path="/receber" element={<QuemDeve />} />
        <Route path="/cobrar" element={<CobrarHoje />} />
        <Route path="/cartao" element={<Cartao />} />
        <Route path="/contas" element={<Contas />} />
        <Route path="/contas/nova" element={<ContaForm />} />
        <Route path="/contas/:id" element={<ContaDetalhe />} />
        <Route path="/contas/:id/editar" element={<ContaForm />} />
        <Route path="/fornecedores/:id" element={<Fornecedor />} />
        <Route path="/correcoes" element={<Correcoes />} />
        <Route path="/correcoes/estoque" element={<EstoqueLote />} />
        <Route path="/correcoes/historico" element={<HistoricoAjustes />} />
        <Route path="/importar" element={<Importar />} />
        <Route path="/relatorios" element={<Relatorios />} />
        <Route path="/configuracoes" element={<Configuracoes />} />
        <Route path="/exportar" element={<Exportar />} />
        <Route path="/catalogo" element={<Catalogo />} />
        <Route path="/pecas" element={<Pecas />} />
        <Route path="/pecas/nova" element={<PecaForm />} />
        <Route path="/pecas/:id" element={<PecaForm />} />
        {admin && <Route path="/usuarios" element={MODO_DEMO ? <UsuariosDemo /> : <Usuarios />} />}
        <Route path="*" element={<Navigate to="/vender" replace />} />
      </Route>
    </Routes>
    </>
  );
}

export function App() {
  return (
    <ProvedorSessao>
      <BrowserRouter basename={import.meta.env.BASE_URL.replace(/\/$/, '') || '/'}>
        <Routes>
          {/* Vitrine pública: abre sem login (link que a loja manda no WhatsApp). */}
          <Route path="/c" element={<CatalogoPublico />} />
          <Route path="/c/:slug" element={<CatalogoPublico />} />
          <Route path="*" element={<Rotas />} />
        </Routes>
      </BrowserRouter>
    </ProvedorSessao>
  );
}
