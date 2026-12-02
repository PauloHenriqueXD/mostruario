import { useLiveQuery } from 'dexie-react-hooks';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useEstadoSinc } from '../componentes/StatusSinc';
import { diasAtraso, somarDias } from '../lib/cobranca';
import { CAMPOS_CONTA, normalizarConta, saldoConta, type Conta } from '../lib/contas';
import { formatarMoeda, hojeISO } from '../lib/formato';
import { db } from '../lib/local';
import { supabase } from '../lib/supabase';
import { arred } from '../lib/venda';

type Filtro = 'abertas' | 'atrasadas' | 'semana' | 'pagas';

function dataBR(iso: string) {
  return iso.split('-').reverse().join('/');
}

/**
 * Contas a pagar: lista por vencimento, atrasadas em destaque. Lançar e pagar
 * pedem internet; sem internet, mostra a cópia do aparelho (só consulta).
 */
export function Contas() {
  const sinc = useEstadoSinc();
  const [filtro, setFiltro] = useState<Filtro>('abertas');
  const [contas, setContas] = useState<Conta[] | null>(null);
  const [pagas, setPagas] = useState<Conta[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const locais = useLiveQuery(() => db.contas.toArray(), []);
  const hoje = hojeISO();

  const carregar = useCallback(async () => {
    if (!navigator.onLine) return;
    setErro(null);
    const abertas = await supabase
      .from('contas_pagar')
      .select(CAMPOS_CONTA)
      .eq('status', 'aberta')
      .eq('ativo', true)
      .order('vencimento')
      .limit(1000);
    if (abertas.error) {
      setErro(
        abertas.error.code === '42P01' || abertas.error.code === 'PGRST205'
          ? 'Falta rodar a migração de contas a pagar no Supabase.'
          : `Não foi possível carregar: ${abertas.error.message}`,
      );
      return;
    }
    setContas((abertas.data as unknown as Conta[]).map(normalizarConta));
  }, []);

  useEffect(() => {
    void carregar();
  }, [carregar, sinc.online]);

  useEffect(() => {
    if (filtro !== 'pagas' || pagas || !navigator.onLine) return;
    void supabase
      .from('contas_pagar')
      .select(CAMPOS_CONTA)
      .eq('status', 'paga')
      .order('atualizado_em', { ascending: false })
      .limit(50)
      .then(({ data }) => setPagas(((data ?? []) as unknown as Conta[]).map(normalizarConta)));
  }, [filtro, pagas]);

  // Sem internet: a cópia do aparelho.
  const abertas: Conta[] = useMemo(
    () =>
      contas ??
      (locais ?? [])
        .map((c) => ({
          ...c,
          lancamento_id: c.id,
          status: 'aberta' as const,
          origem: 'app' as const,
          observacoes: null,
          fornecedor: c.fornecedor_nome ? { nome: c.fornecedor_nome } : null,
        }))
        .sort((a, b) => a.vencimento.localeCompare(b.vencimento)),
    [contas, locais],
  );

  const fimSemana = somarDias(hoje, 6);
  const atrasadas = abertas.filter((c) => c.vencimento < hoje);
  const semana = abertas.filter((c) => c.vencimento >= hoje && c.vencimento <= fimSemana);
  const lista = filtro === 'pagas' ? (pagas ?? []) : filtro === 'atrasadas' ? atrasadas : filtro === 'semana' ? semana : abertas;
  const total = arred(abertas.reduce((s, c) => s + saldoConta(c), 0));
  const totalAtrasado = arred(atrasadas.reduce((s, c) => s + saldoConta(c), 0));
  const totalSemana = arred(semana.reduce((s, c) => s + saldoConta(c), 0));

  return (
    <section className="venda">
      <div className="cabecalho-pagina">
        <h1>Contas a pagar</h1>
        {sinc.online && (
          <Link to="/contas/nova" className="botao primario">
            + Nova conta
          </Link>
        )}
      </div>

      {!sinc.online && <p className="aviso-offline">Sem internet: só consulta. Para lançar ou pagar, conecte-se.</p>}
      {erro && <p className="erro">{erro}</p>}

      <div className="cartao resumo-receber">
        <p className="rotulo">Total a pagar</p>
        <p className="valor-destaque">{formatarMoeda(total)}</p>
        <p className="discreto pequeno">
          {totalAtrasado > 0 && (
            <>
              <span className="erro-texto">atrasado {formatarMoeda(totalAtrasado)}</span> ·{' '}
            </>
          )}
          próximos 7 dias {formatarMoeda(totalSemana)}
        </p>
      </div>

      <div className="opcoes filtros-receber">
        {(
          [
            ['abertas', 'Abertas', abertas.length],
            ['atrasadas', 'Atrasadas', atrasadas.length],
            ['semana', 'Nesta semana', semana.length],
            ['pagas', 'Pagas', null],
          ] as [Filtro, string, number | null][]
        ).map(([f, rotulo, n]) => (
          <button key={f} className={filtro === f ? 'ativo' : ''} onClick={() => setFiltro(f)} disabled={f === 'pagas' && !sinc.online}>
            {rotulo} {n != null && <span className="contagem">{n}</span>}
          </button>
        ))}
      </div>

      {lista.length === 0 ? (
        <p className="discreto">{filtro === 'pagas' && !pagas ? 'Carregando…' : 'Nenhuma conta aqui.'}</p>
      ) : (
        <ul className="lista-vendas">
          {lista.map((c) => {
            const atraso = c.status === 'aberta' ? diasAtraso(c.vencimento, hoje) : 0;
            return (
              <li key={c.id} className={atraso > 0 ? 'conta-atrasada' : ''}>
                <Link to={sinc.online ? `/contas/${c.id}` : '#'}>
                  <span className="res-texto">
                    <strong>{c.descricao}</strong>
                    <span className="discreto pequeno">
                      {[c.fornecedor?.nome, c.total_parcelas > 1 ? `${c.numero}/${c.total_parcelas}` : null, `venc. ${dataBR(c.vencimento)}`]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </span>
                  <span className="res-lado">
                    <span className="preco">{formatarMoeda(c.status === 'paga' ? c.valor : saldoConta(c))}</span>
                    {atraso > 0 && (
                      <span className="selo-situacao erro-selo">
                        {atraso} dia{atraso > 1 ? 's' : ''} de atraso
                      </span>
                    )}
                    {c.status === 'aberta' && c.valor_pago > 0 && <span className="discreto pequeno">de {formatarMoeda(c.valor)}</span>}
                    {c.status === 'paga' && <span className="selo-situacao enviada">paga</span>}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}

    </section>
  );
}
