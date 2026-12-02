import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useEstadoSinc } from '../componentes/StatusSinc';
import { supabase } from '../lib/supabase';

interface Alerta {
  id: string;
  tipo: string;
  mensagem: string;
  venda_id: string | null;
  peca_id: string | null;
  criado_em: string;
}

/** Correções: atalhos e os avisos da sincronização que ainda estão abertos. */
export function Correcoes() {
  const sinc = useEstadoSinc();
  const [alertas, setAlertas] = useState<Alerta[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);

  const carregar = useCallback(async () => {
    const { data, error } = await supabase
      .from('alertas')
      .select('id, tipo, mensagem, venda_id, peca_id, criado_em')
      .eq('resolvido', false)
      .eq('ativo', true)
      .order('criado_em', { ascending: false })
      .limit(50);
    if (error) setErro(error.message);
    else setAlertas((data as Alerta[]) ?? []);
  }, []);

  useEffect(() => {
    if (sinc.online) void carregar();
  }, [carregar, sinc.online]);

  async function resolver(a: Alerta) {
    const { error } = await supabase.from('alertas').update({ resolvido: true }).eq('id', a.id);
    if (error) setErro(error.message);
    else setAlertas((l) => (l ?? []).filter((x) => x.id !== a.id));
  }

  return (
    <section>
      <div className="cabecalho-pagina">
        <h1>Correções</h1>
      </div>
      {!sinc.online && <p className="aviso-offline">Correções precisam de internet.</p>}

      <div className="atalhos-correcao">
        <Link to="/correcoes/estoque" className="cartao atalho">
          <strong>Ajustar estoque</strong>
          <span className="discreto pequeno">Contagem, perda ou quebra de várias peças de uma vez</span>
        </Link>
        <Link to="/correcoes/historico" className="cartao atalho">
          <strong>Histórico de ajustes</strong>
          <span className="discreto pequeno">Tudo o que foi corrigido, com o motivo e quem fez</span>
        </Link>
        <Link to="/vendas?aba=todas" className="cartao atalho">
          <strong>Cancelar ou editar venda</strong>
          <span className="discreto pequeno">Abra a venda e use "Corrigir esta venda"</span>
        </Link>
        <Link to="/clientes" className="cartao atalho">
          <strong>Parcelas, renegociação e crédito</strong>
          <span className="discreto pequeno">Na ficha da cliente, toque em "Corrigir parcelas"</span>
        </Link>
        <Link to="/importar" className="cartao atalho">
          <strong>Importar planilhas</strong>
          <span className="discreto pequeno">Clientes, peças e saldos em aberto de um controle anterior (CSV)</span>
        </Link>
      </div>

      <div className="cartao">
        <h2>Avisos para conferir</h2>
        {erro && <p className="erro pequeno">{erro}</p>}
        {alertas === null && sinc.online && !erro && <p className="discreto">Carregando…</p>}
        {alertas && alertas.length === 0 && <p className="discreto">Nenhum aviso em aberto.</p>}
        {alertas && alertas.length > 0 && (
          <ul className="lista-receber">
            {alertas.map((a) => (
              <li key={a.id}>
                <span className="res-texto">
                  <span>{a.mensagem}</span>
                  <span className="discreto pequeno">
                    {new Date(a.criado_em).toLocaleDateString('pt-BR')}
                    {a.venda_id && (
                      <>
                        {' · '}
                        <Link to={`/vendas/${a.venda_id}`}>ver venda</Link>
                      </>
                    )}
                    {a.peca_id && (
                      <>
                        {' · '}
                        <Link to={`/pecas/${a.peca_id}`}>ver peça</Link>
                      </>
                    )}
                  </span>
                </span>
                <button className="botao mini" onClick={() => void resolver(a)}>
                  Resolvido
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
