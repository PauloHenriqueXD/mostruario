import { useLiveQuery } from 'dexie-react-hooks';
import { useMemo, useState, type ReactNode } from 'react';
import { Link, NavLink } from 'react-router-dom';
import { devedoras, listaCobrar, somarDias, type Devedora } from '../lib/cobranca';
import { formatarMoeda, hojeISO } from '../lib/formato';
import { db } from '../lib/local';
import { arred } from '../lib/venda';

type Filtro = 'todas' | 'atrasadas' | 'hoje' | 'semana';

function dataCurta(iso: string): string {
  const [, m, d] = iso.split('-');
  return `${d}/${m}`;
}

/** Abas do "Receber": quem deve e quem cobrar hoje. */
export function AbasReceber() {
  const parcelas = useLiveQuery(() => db.parcelas.toArray(), []);
  const lembretes = useLiveQuery(() => db.lembretes.toArray(), []);
  const cfg = useLiveQuery(() => db.config.get(1), []);
  const n = useMemo(() => listaCobrar(parcelas ?? [], lembretes ?? [], hojeISO(), cfg).length, [parcelas, lembretes, cfg]);
  return (
    <div className="segmentos abas-receber">
      <NavLink to="/receber" end className={({ isActive }) => (isActive ? 'ativo' : '')}>
        Quem deve
      </NavLink>
      <NavLink to="/cobrar" className={({ isActive }) => (isActive ? 'ativo' : '')}>
        Cobrar hoje{n ? ` (${n})` : ''}
      </NavLink>
    </div>
  );
}

/**
 * Quem deve e quanto: total a receber e as clientes com saldo, atrasadas
 * primeiro. O saldo importado ainda não conferido fica separado
 * e não entra no total. Funciona offline (dados do aparelho).
 */
export function QuemDeve() {
  const [filtro, setFiltro] = useState<Filtro>('todas');
  const clientes = useLiveQuery(() => db.clientes.toArray(), []);
  const parcelas = useLiveQuery(() => db.parcelas.toArray(), []);
  const importado = useLiveQuery(() => db.importados.toArray(), []);
  const hoje = hojeISO();
  const fimSemana = somarDias(hoje, 6);

  const mapa = useMemo(() => devedoras(parcelas ?? [], hoje), [parcelas, hoje]);
  const nomes = useMemo(() => new Map((clientes ?? []).map((c) => [c.id, c])), [clientes]);

  // Vencimentos de cada cliente nos próximos 7 dias (para o filtro da semana).
  const venceSemana = useMemo(() => {
    const s = new Set<string>();
    for (const p of parcelas ?? [])
      if (p.status === 'aberta' && p.vencimento >= hoje && p.vencimento <= fimSemana && p.valor - p.valor_pago - p.desconto > 0.004)
        s.add(p.cliente_id);
    return s;
  }, [parcelas, hoje, fimSemana]);

  const todas = [...mapa.values()];
  const contagem: Record<Filtro, number> = {
    todas: todas.length,
    atrasadas: todas.filter((d) => d.vencido > 0.004).length,
    hoje: todas.filter((d) => d.vence_hoje > 0.004).length,
    semana: todas.filter((d) => venceSemana.has(d.cliente_id)).length,
  };

  const lista = todas
    .filter((d) =>
      filtro === 'atrasadas' ? d.vencido > 0.004 : filtro === 'hoje' ? d.vence_hoje > 0.004 : filtro === 'semana' ? venceSemana.has(d.cliente_id) : true,
    )
    .sort(
      (a, b) =>
        b.dias_atraso - a.dias_atraso ||
        (a.proximo ?? '9999').localeCompare(b.proximo ?? '9999') ||
        (nomes.get(a.cliente_id)?.nome ?? '').localeCompare(nomes.get(b.cliente_id)?.nome ?? ''),
    );

  const total = arred(todas.reduce((s, d) => s + d.saldo, 0));
  const atualizado = arred(todas.reduce((s, d) => s + d.atualizado, 0));
  const vencido = arred(todas.reduce((s, d) => s + d.vencido, 0));

  const aConferir = (importado ?? []).filter((l) => !l.conferido_em && l.aberto > 0.004);
  const totalImportado = arred(aConferir.reduce((s, l) => s + l.aberto, 0));

  if (!clientes || !parcelas) return <p className="discreto">Carregando…</p>;

  return (
    <section className="venda">
      <div className="cabecalho-pagina">
        <h1>Receber</h1>
        <AbasReceber />
      </div>

      <div className="cartao resumo-receber">
        <p className="rotulo">Total a receber</p>
        <p className="valor-destaque">{formatarMoeda(total)}</p>
        <p className="discreto pequeno">
          {todas.length} cliente{todas.length === 1 ? '' : 's'}
          {vencido > 0.004 && (
            <>
              {' · '}
              <span className="erro-texto">vencido {formatarMoeda(vencido)}</span>
            </>
          )}
          {atualizado > total + 0.004 && ` · com multa e juros ${formatarMoeda(atualizado)}`}
        </p>
      </div>

      <div className="opcoes filtros-receber">
        {(
          [
            ['todas', 'Todas'],
            ['atrasadas', 'Atrasadas'],
            ['hoje', 'Vence hoje'],
            ['semana', 'Nesta semana'],
          ] as [Filtro, string][]
        ).map(([f, rotulo]) => (
          <button key={f} className={filtro === f ? 'ativo' : ''} onClick={() => setFiltro(f)}>
            {rotulo} <span className="contagem">{contagem[f]}</span>
          </button>
        ))}
      </div>

      {lista.length === 0 ? (
        <p className="discreto">{todas.length ? 'Ninguém neste filtro.' : 'Nenhuma cliente com parcela em aberto.'}</p>
      ) : (
        <ul className="lista-vendas lista-devedoras">
          {lista.map((d) => (
            <LinhaDevedora key={d.cliente_id} d={d} nome={nomes.get(d.cliente_id)?.nome ?? 'Cliente'} hoje={hoje} />
          ))}
        </ul>
      )}

      {aConferir.length > 0 && (
        <details className="bloco bloco-a-conferir">
          <summary>
            Saldo importado a conferir · {aConferir.length} cliente{aConferir.length === 1 ? '' : 's'} · {formatarMoeda(totalImportado)}
          </summary>
          <p className="discreto pequeno">
            Saldos importados de planilha, ainda não conferidos. Não entra no total acima. Abra a cliente para definir o saldo atual.
          </p>
          <ul className="lista-vendas">
            {aConferir
              .map((l) => ({ l, c: nomes.get(l.cliente_id) }))
              .filter((x) => x.c)
              .sort((a, b) => a.c!.nome.localeCompare(b.c!.nome))
              .map(({ l, c }) => (
                <li key={l.cliente_id}>
                  <Link to={`/clientes/${l.cliente_id}`}>
                    <span className="res-texto">
                      <strong>{c!.nome}</strong>
                      <span className="discreto pequeno">
                        {l.parcelas_abertas} parcela{l.parcelas_abertas === 1 ? '' : 's'} na importação
                      </span>
                    </span>
                    <span className="res-lado">
                      <span className="selo-situacao pendente">{formatarMoeda(l.aberto)}</span>
                    </span>
                  </Link>
                </li>
              ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function LinhaDevedora({ d, nome, hoje }: { d: Devedora; nome: string; hoje: string }) {
  let situacao: ReactNode;
  if (d.dias_atraso > 0)
    situacao = (
      <span className="selo-situacao erro-selo">
        {d.dias_atraso} dia{d.dias_atraso > 1 ? 's' : ''} de atraso
      </span>
    );
  else if (d.vence_hoje > 0.004) situacao = <span className="selo-situacao aviso-selo">vence hoje</span>;
  else if (d.proximo) situacao = <span className="discreto pequeno">próx. {dataCurta(d.proximo)}</span>;
  return (
    <li className="linha-devedora">
      <Link to={`/clientes/${d.cliente_id}`}>
        <span className="res-texto">
          <strong>{nome}</strong>
          <span className="discreto pequeno">
            {d.vencido > 0.004 ? `Vencido ${formatarMoeda(d.vencido)}` : `${d.parcelas} parcela${d.parcelas === 1 ? '' : 's'}`}
            {d.atualizado > d.saldo + 0.004 && ` · atualizado ${formatarMoeda(d.atualizado)}`}
            {d.proximo && d.proximo !== hoje && d.dias_atraso > 0 && ` · próx. ${dataCurta(d.proximo)}`}
          </span>
        </span>
        <span className="res-lado">
          <span className="preco">{formatarMoeda(d.saldo)}</span>
          {situacao}
        </span>
      </Link>
      <Link to={`/clientes/${d.cliente_id}/receber`} className="botao mini primario atalho-receber">
        Receber
      </Link>
    </li>
  );
}
