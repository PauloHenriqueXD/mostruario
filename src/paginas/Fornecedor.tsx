import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { CAMPOS_CONTA, normalizarConta, saldoConta, type Conta } from '../lib/contas';
import { formatarMoeda, hojeISO } from '../lib/formato';
import { mensagemErro, supabase } from '../lib/supabase';
import { arred } from '../lib/venda';

interface FornecedorFicha {
  id: string;
  nome: string;
  telefone: string | null;
  contato: string | null;
}

function dataBR(iso: string | null) {
  return iso ? iso.slice(0, 10).split('-').reverse().join('/') : '—';
}

/** Ficha do fornecedor: contato e contas a pagar em aberto. Precisa de internet. */
export function Fornecedor() {
  const { id } = useParams();
  const [forn, setForn] = useState<FornecedorFicha | null>(null);
  const [contas, setContas] = useState<Conta[]>([]);
  const [erro, setErro] = useState<string | null>(null);

  const carregar = useCallback(async () => {
    const [f, c] = await Promise.all([
      supabase.from('fornecedores').select('id, nome, telefone, contato').eq('id', id!).single(),
      supabase.from('contas_pagar').select(CAMPOS_CONTA).eq('fornecedor_id', id!).neq('status', 'cancelada').order('vencimento'),
    ]);
    if (f.error) return setErro(mensagemErro(f.error));
    setForn(f.data as FornecedorFicha);
    setContas(((c.data ?? []) as unknown as Conta[]).map(normalizarConta));
  }, [id]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  if (!navigator.onLine) return <p className="aviso-offline">A ficha do fornecedor precisa de internet.</p>;
  if (erro && !forn) return <p className="erro">{erro}</p>;
  if (!forn) return <p className="discreto">Carregando…</p>;

  const abertas = contas.filter((c) => c.status === 'aberta');

  return (
    <section className="venda-detalhe">
      <Link to="/contas" className="voltar">
        ← Contas a pagar
      </Link>
      <div className="cabecalho-pagina">
        <h1>{forn.nome}</h1>
        <Link to={`/contas/nova?fornecedor=${forn.id}`} className="botao">
          + Conta
        </Link>
      </div>
      {(forn.contato || forn.telefone) && (
        <p className="discreto" style={{ marginTop: -8 }}>
          {[forn.contato, forn.telefone].filter(Boolean).join(' · ')}
        </p>
      )}

      <div className="cartao resumo-venda">
        <p className="linha-valor total-linha" style={{ borderTop: 0, paddingTop: 0 }}>
          <span>A pagar</span>
          <strong>{formatarMoeda(arred(abertas.reduce((s, c) => s + saldoConta(c), 0)))}</strong>
        </p>
        {abertas.length ? (
          <ul className="lista-receber">
            {abertas.map((c) => (
              <li key={c.id} className={c.vencimento < hojeISO() ? 'vencida' : ''}>
                <Link to={`/contas/${c.id}`}>
                  {c.descricao}
                  {c.total_parcelas > 1 ? ` · ${c.numero}/${c.total_parcelas}` : ''} · venc. {dataBR(c.vencimento)}
                </Link>
                <strong>{formatarMoeda(saldoConta(c))}</strong>
              </li>
            ))}
          </ul>
        ) : (
          <p className="discreto">Nenhuma conta em aberto.</p>
        )}
      </div>
      {erro && <p className="erro">{erro}</p>}
    </section>
  );
}
