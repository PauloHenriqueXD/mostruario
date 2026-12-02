import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useEstadoSinc } from '../componentes/StatusSinc';
import { listarVendasServidor, type VendaResumo } from '../lib/correcoes';
import { formatarMoeda } from '../lib/formato';
import { db } from '../lib/local';
import { sincronizar } from '../lib/sincronizacao';
import { descreverPagamento, rotuloVenda } from '../lib/venda';

const NOMES_FORMA: Record<string, string> = {
  dinheiro: 'Dinheiro',
  pix: 'Pix',
  cartao_debito: 'Débito',
  cartao_credito: 'Crédito',
  link: 'Link',
  crediario: 'Crediário',
};

/** Vendas feitas neste aparelho (as mais recentes primeiro). */
export function Vendas() {
  const vendas = useLiveQuery(() => db.vendas.orderBy('data').reverse().limit(200).toArray(), []);
  const sinc = useEstadoSinc();
  // "Todas": vendas de todos os aparelhos, direto do servidor (para corrigir no PC).
  const [params] = useSearchParams();
  const [aba, setAba] = useState<'aparelho' | 'todas'>(params.get('aba') === 'todas' ? 'todas' : 'aparelho');
  const [busca, setBusca] = useState('');
  const [todas, setTodas] = useState<VendaResumo[] | null>(null);
  const [erroTodas, setErroTodas] = useState<string | null>(null);

  useEffect(() => {
    if (aba !== 'todas' || !sinc.online) return;
    let ativo = true;
    const t = window.setTimeout(() => {
      listarVendasServidor(busca)
        .then((l) => ativo && (setTodas(l), setErroTodas(null)))
        .catch((e: Error) => ativo && setErroTodas(e.message));
    }, 300);
    return () => {
      ativo = false;
      window.clearTimeout(t);
    };
  }, [aba, busca, sinc.online, sinc.ultimaSinc]);

  return (
    <section>
      <div className="cabecalho-pagina">
        <h1>Vendas</h1>
        <Link to="/vender" className="botao primario">
          + Nova venda
        </Link>
      </div>

      {(sinc.pendentes > 0 || sinc.comErro > 0) && (
        <div className={sinc.comErro ? 'erro faixa-sinc' : 'cartao faixa-sinc'}>
          <span>
            {sinc.pendentes} envio{sinc.pendentes > 1 ? 's' : ''} aguardando
            {sinc.online ? '' : ' · sem internet: envia sozinho quando a conexão voltar'}
          </span>
          <button className="botao mini" disabled={!sinc.online || sinc.sincronizando} onClick={() => void sincronizar()}>
            {sinc.sincronizando ? 'Enviando…' : 'Enviar agora'}
          </button>
        </div>
      )}
      {sinc.erro && <p className="erro">Erro na sincronização: {sinc.erro}</p>}

      <div className="segmentos" style={{ marginBottom: 12 }}>
        <button className={aba === 'aparelho' ? 'ativo' : ''} onClick={() => setAba('aparelho')}>
          Neste aparelho
        </button>
        <button className={aba === 'todas' ? 'ativo' : ''} onClick={() => setAba('todas')}>
          Todas
        </button>
      </div>

      {aba === 'todas' && (
        <>
          {!sinc.online && <p className="aviso-offline">Sem internet: "Todas" precisa de conexão.</p>}
          <input
            type="search"
            placeholder="Nome da cliente ou nº da venda"
            value={busca}
            onChange={(e) => setBusca(e.target.value)}
            style={{ marginBottom: 8 }}
          />
          {erroTodas && <p className="erro">{erroTodas}</p>}
          {todas && todas.length === 0 && <p className="discreto">Nenhuma venda encontrada.</p>}
          <ul className="lista-vendas">
            {todas?.map((v) => (
              <li key={v.id}>
                <Link to={`/vendas/${v.id}`}>
                  <span className="res-texto">
                    <strong className={v.status === 'cancelada' ? 'riscado' : ''}>{v.cliente?.nome ?? 'Sem cliente'}</strong>
                    <span className="discreto">
                      Venda nº {v.numero} · {new Date(v.data).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}
                    </span>
                    <span className="discreto pequeno">{NOMES_FORMA[v.forma_pagamento] ?? v.forma_pagamento}</span>
                  </span>
                  <span className="res-lado">
                    <span className={`preco${v.status === 'cancelada' ? ' riscado' : ''}`}>{formatarMoeda(Number(v.total))}</span>
                    {v.status === 'cancelada' && <span className="selo-situacao erro-selo">Cancelada</span>}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}

      {aba === 'aparelho' && vendas && vendas.length === 0 && <p className="discreto">Nenhuma venda feita neste aparelho ainda.</p>}

      {aba === 'aparelho' && (
      <ul className="lista-vendas">
        {vendas?.map((v) => (
          <li key={v.id}>
            <Link to={`/vendas/${v.id}`}>
              <span className="res-texto">
                <strong>{v.cliente?.nome ?? 'Sem cliente'}</strong>
                <span className="discreto">
                  {rotuloVenda(v)} · {new Date(v.data).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}
                </span>
                <span className="discreto pequeno">{descreverPagamento(v)}</span>
              </span>
              <span className="res-lado">
                <span className={`preco${v.cancelada ? ' riscado' : ''}`}>{formatarMoeda(v.total)}</span>
                {v.cancelada ? (
                  <span className="selo-situacao erro-selo">Cancelada</span>
                ) : (
                  <SeloSituacao situacao={v.situacao} avisos={v.avisos.length} />
                )}
              </span>
            </Link>
          </li>
        ))}
      </ul>
      )}
    </section>
  );
}

export function SeloSituacao({ situacao, avisos }: { situacao: string; avisos: number }) {
  if (situacao === 'erro') return <span className="selo-situacao erro-selo">Erro no envio</span>;
  if (situacao === 'pendente') return <span className="selo-situacao pendente">Aguardando envio</span>;
  if (avisos) return <span className="selo-situacao aviso-selo">Enviada · conferir</span>;
  return <span className="selo-situacao enviada">Enviada</span>;
}
