import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useEstadoSinc } from '../componentes/StatusSinc';
import { formatarMoeda } from '../lib/formato';
import { db } from '../lib/local';
import {
  PERIODOS,
  baixarArquivo,
  buscarClientes,
  buscarFluxo,
  buscarLucro,
  buscarParadas,
  buscarPecas,
  dataBR,
  datasDoPeriodo,
  exportarRelatorio,
  linkSumida,
  mesAnterior,
  mesesDesde,
  rotuloMes,
  type ClienteRel,
  type MesLucro,
  type PecaParada,
  type Periodo,
  type RelPecas,
  type SemanaFluxo,
} from '../lib/relatorios';

type Aba = 'lucro' | 'pecas' | 'fluxo' | 'clientes';
const ABAS: { valor: Aba; rotulo: string }[] = [
  { valor: 'lucro', rotulo: 'Lucro' },
  { valor: 'pecas', rotulo: 'Peças' },
  { valor: 'fluxo', rotulo: 'Fluxo' },
  { valor: 'clientes', rotulo: 'Clientes' },
];

const moeda = formatarMoeda;
/** R$ sem centavos, para os rótulos curtos dos gráficos. */
const curto = (v: number) => (Math.abs(v) >= 1000 ? `${(v / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mil` : Math.round(v).toLocaleString('pt-BR'));

function Variacao({ atual, antes }: { atual: number; antes: number | undefined }) {
  if (antes === undefined || Math.abs(antes) < 0.01) return null;
  const p = ((atual - antes) / Math.abs(antes)) * 100;
  const sobe = p >= 0;
  return (
    <span className={`variacao ${sobe ? 'sobe' : 'desce'}`}>
      {sobe ? '▲' : '▼'} {Math.abs(p).toLocaleString('pt-BR', { maximumFractionDigits: 0 })}%
    </span>
  );
}

function Destaque({ rotulo, valor, antes, nota }: { rotulo: string; valor: number; antes?: number; nota?: ReactNode }) {
  return (
    <div className="destaque">
      <span className="rotulo">{rotulo}</span>
      <strong>{moeda(valor)}</strong>
      <span className="pequeno discreto">
        <Variacao atual={valor} antes={antes} /> {nota}
      </span>
    </div>
  );
}

/** Barra horizontal simples (proporcional ao maior valor da lista). */
function Barra({ valor, max, classe = '' }: { valor: number; max: number; classe?: string }) {
  const w = max > 0 ? Math.max(0, Math.min(100, (valor / max) * 100)) : 0;
  return (
    <span className="barra-trilho">
      <span className={`barra-cheia ${classe}`} style={{ width: `${w}%` }} />
    </span>
  );
}

export function Relatorios() {
  const sinc = useEstadoSinc();
  const cfg = useLiveQuery(() => db.config.get(1), []);
  const [params, setParams] = useSearchParams();
  const aba = (params.get('aba') as Aba) || 'lucro';
  const [periodo, setPeriodo] = useState<Periodo>('12m');
  const [deOutro, setDeOutro] = useState(() => datasDoPeriodo('12m').de);
  const [ateOutro, setAteOutro] = useState(() => datasDoPeriodo('12m').ate);
  const [exportando, setExportando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [carregando, setCarregando] = useState(false);

  const { de, ate } = periodo === 'outro' ? { de: deOutro, ate: ateOutro } : datasDoPeriodo(periodo);

  const [lucro, setLucro] = useState<MesLucro[] | null>(null);
  const [pecas, setPecas] = useState<RelPecas | null>(null);
  const [diasParada, setDiasParada] = useState(90);
  const [paradas, setParadas] = useState<PecaParada[] | null>(null);
  const [fluxo, setFluxo] = useState<SemanaFluxo[] | null>(null);
  const [clientes, setClientes] = useState<ClienteRel[] | null>(null);

  useEffect(() => {
    if (!sinc.online || !de || !ate) return;
    let cancelado = false;
    setErro(null);
    setCarregando(true);
    const tarefa =
      aba === 'lucro'
        ? buscarLucro(mesAnterior(de), ate).then((r) => !cancelado && setLucro(r))
        : aba === 'pecas'
          ? Promise.all([buscarPecas(de, ate), buscarParadas(diasParada)]).then(
              ([p, q]) => !cancelado && (setPecas(p), setParadas(q)),
            )
          : aba === 'fluxo'
            ? buscarFluxo(8).then((r) => !cancelado && setFluxo(r))
            : buscarClientes(de, ate).then((r) => !cancelado && setClientes(r));
    tarefa
      .catch((e: Error) => !cancelado && setErro(e.message))
      .finally(() => !cancelado && setCarregando(false));
    return () => {
      cancelado = true;
    };
  }, [aba, de, ate, diasParada, sinc.online]);

  async function exportar() {
    setExportando(true);
    setErro(null);
    try {
      const { blob, nome } = await exportarRelatorio({
        de,
        ate,
        lucro: lucro?.filter((m) => m.mes >= de.slice(0, 7) + '-01'),
        pecas: pecas ?? undefined,
        paradas: paradas ? { dias: diasParada, lista: paradas } : undefined,
        fluxo: fluxo ?? undefined,
        clientes: clientes ?? undefined,
      });
      baixarArquivo(blob, nome);
    } catch (e) {
      setErro((e as Error).message);
    } finally {
      setExportando(false);
    }
  }

  const usaPeriodo = aba !== 'fluxo';

  return (
    <section className="relatorios">
      <div className="cabecalho-pagina">
        <h1>Relatórios</h1>
        <button className="botao" disabled={exportando || !sinc.online || carregando} onClick={() => void exportar()}>
          {exportando ? 'Gerando…' : 'Excel'}
        </button>
      </div>
      {!sinc.online && <p className="aviso-offline">Relatórios precisam de internet.</p>}

      <div className="segmentos abas-relatorio" role="tablist">
        {ABAS.map((a) => (
          <button key={a.valor} role="tab" aria-selected={aba === a.valor} className={aba === a.valor ? 'ativo' : ''} onClick={() => setParams({ aba: a.valor }, { replace: true })}>
            {a.rotulo}
          </button>
        ))}
      </div>

      {usaPeriodo && (
        <div className="filtros-relatorio">
          <select value={periodo} onChange={(e) => setPeriodo(e.target.value as Periodo)} aria-label="Período">
            {PERIODOS.map((p) => (
              <option key={p.valor} value={p.valor}>
                {p.rotulo}
              </option>
            ))}
          </select>
          {periodo === 'outro' && (
            <>
              <input type="date" aria-label="De" value={deOutro} onChange={(e) => setDeOutro(e.target.value)} />
              <input type="date" aria-label="Até" value={ateOutro} onChange={(e) => setAteOutro(e.target.value)} />
            </>
          )}
        </div>
      )}

      {erro && <p className="erro">{erro}</p>}
      {carregando && <p className="discreto pequeno">Calculando…</p>}

      {aba === 'lucro' && lucro && <AbaLucro meses={lucro} de={de} />}
      {aba === 'pecas' && pecas && (
        <AbaPecas rel={pecas} paradas={paradas} dias={diasParada} setDias={setDiasParada} />
      )}
      {aba === 'fluxo' && fluxo && <AbaFluxo semanas={fluxo} />}
      {aba === 'clientes' && clientes && <AbaClientes lista={clientes} linkMsg={(c) => linkSumida(c, cfg)} />}
    </section>
  );
}

// ---------------------------------------------------------------------
// Lucro
// ---------------------------------------------------------------------
function AbaLucro({ meses: todos, de }: { meses: MesLucro[]; de: string }) {
  const inicio = de.slice(0, 7) + '-01';
  const meses = todos.filter((m) => m.mes >= inicio);
  const anterior = (mes: string) => {
    const i = todos.findIndex((m) => m.mes === mes);
    return i > 0 ? todos[i - 1] : undefined;
  };
  const ultimo = meses[meses.length - 1];
  const antes = ultimo ? anterior(ultimo.mes) : undefined;
  const soma = meses.reduce(
    (s, m) => ({
      fat: s.fat + m.faturamento,
      lucro: s.lucro + m.lucro,
      rec: s.rec + m.recebido,
      vendas: s.vendas + m.vendas,
    }),
    { fat: 0, lucro: 0, rec: 0, vendas: 0 },
  );
  const max = Math.max(1, ...meses.map((m) => Math.max(m.faturamento, m.recebido)));

  if (!meses.length) return <p className="discreto">Nenhuma venda no período.</p>;

  return (
    <>
      {ultimo && (
        <div className="cartao">
          <h2>{rotuloMes(ultimo.mes)} · comparado a {antes ? rotuloMes(antes.mes) : 'o mês anterior'}</h2>
          <div className="destaques">
            <Destaque rotulo="Faturado" valor={ultimo.faturamento} antes={antes?.faturamento} nota={`${ultimo.vendas} vendas`} />
            <Destaque rotulo="Lucro" valor={ultimo.lucro} antes={antes?.lucro} nota={ultimo.faturamento > 0 ? `${Math.round((ultimo.lucro / ultimo.faturamento) * 100)}% do faturado` : ''} />
            <Destaque rotulo="Recebido de fato" valor={ultimo.recebido} antes={antes?.recebido} />
          </div>
          <p className="discreto pequeno">
            Lucro = faturado − custo das peças − taxas do cartão. Recebido = o dinheiro que entrou no mês (Pix, dinheiro, cartão que caiu e
            parcelas pagas), não importa de quando era a venda.
          </p>
        </div>
      )}

      <div className="cartao">
        <h2>Mês a mês</h2>
        <div className="legenda">
          <span><i className="cor-faturado" /> Faturado</span>
          <span><i className="cor-recebido" /> Recebido</span>
        </div>
        <ul className="grafico-meses">
          {[...meses].reverse().map((m) => (
            <li key={m.mes}>
              <span className="mes">{rotuloMes(m.mes)}</span>
              <span className="barras">
                <span className="linha-barra" title={`Faturado ${moeda(m.faturamento)}`}>
                  <Barra valor={m.faturamento} max={max} classe="cor-faturado" />
                  <span className="valor">{curto(m.faturamento)}</span>
                </span>
                  <span className="linha-barra" title={`Recebido ${moeda(m.recebido)}`}>
                    <Barra valor={m.recebido} max={max} classe="cor-recebido" />
                    <span className="valor">{curto(m.recebido)}</span>
                  </span>
              </span>
              <span className="lucro-mes">
                <span className="pequeno discreto">lucro</span> {curto(m.lucro)}
              </span>
            </li>
          ))}
        </ul>
        <p className="total-relatorio">
          No período: <strong>{moeda(soma.fat)}</strong> faturado em {soma.vendas} vendas · lucro <strong>{moeda(soma.lucro)}</strong> ·
          recebido <strong>{moeda(soma.rec)}</strong>
        </p>
      </div>

      <details className="cartao">
        <summary>Tabela detalhada</summary>
        <div className="rolagem-tabela">
          <table className="tabela-relatorio">
            <thead>
              <tr>
                <th>Mês</th>
                <th>Vendas</th>
                <th>Faturado</th>
                <th>Custo</th>
                <th>Taxas</th>
                <th>Lucro</th>
                <th>Recebido</th>
              </tr>
            </thead>
            <tbody>
              {meses.map((m) => (
                <tr key={m.mes}>
                  <td>{rotuloMes(m.mes)}</td>
                  <td>{m.vendas}</td>
                  <td>{moeda(m.faturamento)}</td>
                  <td>{moeda(m.custo)}</td>
                  <td>{moeda(m.taxas)}</td>
                  <td>{moeda(m.lucro)}</td>
                  <td>{moeda(m.recebido)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </>
  );
}

// ---------------------------------------------------------------------
// Peças
// ---------------------------------------------------------------------
function AbaPecas({
  rel,
  paradas,
  dias,
  setDias,
}: {
  rel: RelPecas;
  paradas: PecaParada[] | null;
  dias: number;
  setDias: (d: number) => void;
}) {
  const [ver, setVer] = useState<'vendidas' | 'categorias' | 'paradas'>('vendidas');
  const [todas, setTodas] = useState(false);
  const top = todas ? rel.pecas : rel.pecas.slice(0, 20);
  const maxQ = Math.max(1, ...rel.pecas.map((p) => p.quantidade));
  const maxC = Math.max(1, ...rel.categorias.map((c) => c.valor));
  const parado = useMemo(
    () => (paradas ?? []).reduce((s, p) => ({ un: s.un + p.estoque, custo: s.custo + p.custo * p.estoque }), { un: 0, custo: 0 }),
    [paradas],
  );

  return (
    <>
      <div className="segmentos sub-abas">
        <button className={ver === 'vendidas' ? 'ativo' : ''} onClick={() => setVer('vendidas')}>
          Mais vendidas
        </button>
        <button className={ver === 'categorias' ? 'ativo' : ''} onClick={() => setVer('categorias')}>
          Categorias
        </button>
        <button className={ver === 'paradas' ? 'ativo' : ''} onClick={() => setVer('paradas')}>
          Paradas
        </button>
      </div>

      {ver === 'vendidas' && (
        <div className="cartao">
          <p className="discreto pequeno">
            {rel.total_pecas.toLocaleString('pt-BR')} peças vendidas no período, {moeda(rel.total_valor)}.
          </p>
          {!rel.pecas.length && <p className="discreto">Nenhuma venda no período.</p>}
          <ol className="ranking">
            {top.map((p, i) => (
              <li key={(p.peca_id ?? p.descricao) + i}>
                <span className="pos">{i + 1}</span>
                <span className="res-texto">
                  {p.peca_id ? (
                    <Link to={`/pecas/${p.peca_id}`}>
                      <strong>{p.codigo}</strong> {p.descricao}
                    </Link>
                  ) : (
                    <span>
                      <strong>{p.codigo}</strong> {p.descricao}
                    </span>
                  )}
                  <Barra valor={p.quantidade} max={maxQ} classe="cor-faturado" />
                  <span className="discreto pequeno">
                    {moeda(p.valor)}
                    {p.estoque != null && ` · ${p.estoque} em estoque`}
                  </span>
                </span>
                <strong className="qtd">{p.quantidade}</strong>
              </li>
            ))}
          </ol>
          {rel.pecas.length > 20 && (
            <button className="botao mini" onClick={() => setTodas((t) => !t)}>
              {todas ? 'Mostrar só as 20 primeiras' : `Ver as ${rel.pecas.length}`}
            </button>
          )}
        </div>
      )}

      {ver === 'categorias' && (
        <div className="cartao">
          <ul className="ranking">
            {rel.categorias.map((c) => (
              <li key={c.categoria}>
                <span className="res-texto">
                  <span>
                    <strong>{c.categoria}</strong>
                  </span>
                  <Barra valor={c.valor} max={maxC} classe="cor-faturado" />
                  <span className="discreto pequeno">
                    {c.quantidade} peças · lucro {moeda(c.valor - c.custo)}
                  </span>
                </span>
                <strong className="qtd">{curto(c.valor)}</strong>
              </li>
            ))}
          </ul>
        </div>
      )}

      {ver === 'paradas' && (
        <div className="cartao">
          <div className="segmentos" style={{ marginBottom: 10 }}>
            {[90, 180].map((d) => (
              <button key={d} className={dias === d ? 'ativo' : ''} onClick={() => setDias(d)}>
                {d} dias
              </button>
            ))}
          </div>
          {paradas && (
            <p className="discreto pequeno">
              {paradas.length} peças com estoque sem vender há {dias} dias ou mais · {parado.un} unidades · {moeda(parado.custo)} de custo
              parado.
            </p>
          )}
          <ul className="lista-receber">
            {(paradas ?? []).map((p) => (
              <li key={p.peca_id}>
                <span className="res-texto">
                  <Link to={`/pecas/${p.peca_id}`}>
                    <strong>{p.codigo}</strong> {p.descricao}
                  </Link>
                  <span className="discreto pequeno">
                    {p.ultima_venda ? `última venda ${dataBR(p.ultima_venda)}` : `nunca vendida · entrou ${dataBR(p.data_entrada)}`} ·{' '}
                    {p.estoque} un.
                  </span>
                </span>
                <strong className="qtd">{p.dias_parada}d</strong>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------------
// Fluxo de caixa
// ---------------------------------------------------------------------
function AbaFluxo({ semanas }: { semanas: SemanaFluxo[] }) {
  const atrasado = semanas.find((s) => s.semana === 0);
  const prox = semanas.filter((s) => s.semana > 0);
  const max = Math.max(1, ...prox.map((s) => Math.max(s.parcelas + s.cartao, s.contas)));
  let acumulado = 0;
  const tot = prox.reduce((t, s) => ({ entra: t.entra + s.parcelas + s.cartao, sai: t.sai + s.contas }), { entra: 0, sai: 0 });

  return (
    <>
      <div className="cartao">
        <h2>Próximas 8 semanas</h2>
        <div className="destaques">
          <Destaque rotulo="Vai entrar" valor={tot.entra} nota="crediário + cartão" />
          <Destaque rotulo="Vai sair" valor={tot.sai} nota="contas a pagar" />
          <Destaque rotulo="Sobra" valor={tot.entra - tot.sai} />
        </div>
        {tot.entra === 0 && tot.sai === 0 && (
          <p className="discreto pequeno">
            Nada a receber nem a pagar nas próximas semanas. O saldo importado só entra aqui depois que o saldo da cliente é
            definido na ficha dela; as contas a pagar, quando forem lançadas no menu Contas.
          </p>
        )}
        <div className="legenda">
          <span><i className="cor-entra" /> Entra</span>
          <span><i className="cor-sai" /> Sai</span>
        </div>
        <ul className="grafico-meses fluxo">
          {prox.map((s) => {
            const entra = s.parcelas + s.cartao;
            acumulado += entra - s.contas;
            return (
              <li key={s.semana}>
                <span className="mes">
                  {dataBR(s.inicio).slice(0, 5)}
                  <span className="discreto pequeno"> a {dataBR(s.fim).slice(0, 5)}</span>
                </span>
                <span className="barras">
                  <span className="linha-barra" title={`Crediário ${moeda(s.parcelas)} + cartão ${moeda(s.cartao)}`}>
                    <Barra valor={entra} max={max} classe="cor-entra" />
                    <span className="valor">{curto(entra)}</span>
                  </span>
                  <span className="linha-barra" title={`Contas ${moeda(s.contas)}`}>
                    <Barra valor={s.contas} max={max} classe="cor-sai" />
                    <span className="valor">{curto(s.contas)}</span>
                  </span>
                </span>
                <span className={`lucro-mes ${acumulado < 0 ? 'erro-texto' : ''}`}>
                  <span className="pequeno discreto">acum.</span> {curto(acumulado)}
                </span>
              </li>
            );
          })}
        </ul>
        <p className="discreto pequeno">
          Entra = parcelas do crediário que vencem na semana + cartão que deve cair na conta. Sai = contas a pagar que vencem. "Acum." é
          quanto sobra somando desde hoje.
        </p>
      </div>
      {atrasado && (atrasado.parcelas > 0 || atrasado.contas > 0 || atrasado.cartao > 0) && (
        <div className="cartao">
          <h2>Já venceu</h2>
          <ul className="lista-receber">
            {atrasado.parcelas > 0 && (
              <li>
                <Link to="/receber">Parcelas atrasadas a receber</Link>
                <strong>{moeda(atrasado.parcelas)}</strong>
              </li>
            )}
            {atrasado.cartao > 0 && (
              <li>
                <Link to="/cartao">Cartão que já devia ter caído (conferir)</Link>
                <strong>{moeda(atrasado.cartao)}</strong>
              </li>
            )}
            {atrasado.contas > 0 && (
              <li>
                <Link to="/contas">Contas vencidas a pagar</Link>
                <strong className="erro-texto">{moeda(atrasado.contas)}</strong>
              </li>
            )}
          </ul>
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------------
// Clientes
// ---------------------------------------------------------------------
function AbaClientes({ lista, linkMsg }: { lista: ClienteRel[]; linkMsg: (c: ClienteRel) => string }) {
  const [ver, setVer] = useState<'ranking' | 'sumidas'>('ranking');
  const [meses, setMeses] = useState(6);
  const [todas, setTodas] = useState(false);
  const noPeriodo = lista.filter((c) => c.compras > 0);
  const top = todas ? noPeriodo : noPeriodo.slice(0, 30);
  const max = Math.max(1, ...noPeriodo.map((c) => c.total));
  const total = noPeriodo.reduce((s, c) => s + c.total, 0);
  const compras = noPeriodo.reduce((s, c) => s + c.compras, 0);
  const sumidas = useMemo(
    () =>
      lista
        .filter((c) => mesesDesde(c.ultima) >= meses)
        .sort((a, b) => b.total_geral - a.total_geral)
        .slice(0, 150),
    [lista, meses],
  );

  return (
    <>
      <div className="segmentos sub-abas">
        <button className={ver === 'ranking' ? 'ativo' : ''} onClick={() => setVer('ranking')}>
          Quem mais compra
        </button>
        <button className={ver === 'sumidas' ? 'ativo' : ''} onClick={() => setVer('sumidas')}>
          Sumidas
        </button>
      </div>

      {ver === 'ranking' && (
        <div className="cartao">
          <div className="destaques">
            <Destaque rotulo="Vendido com cliente" valor={total} nota={`${noPeriodo.length} clientes · ${compras} compras`} />
            <Destaque rotulo="Ticket médio" valor={compras ? total / compras : 0} />
          </div>
          <ol className="ranking">
            {top.map((c, i) => (
              <li key={c.cliente_id}>
                <span className="pos">{i + 1}</span>
                <span className="res-texto">
                  <Link to={`/clientes/${c.cliente_id}`}>{c.nome}</Link>
                  <Barra valor={c.total} max={max} classe="cor-faturado" />
                  <span className="discreto pequeno">
                    {c.compras} compra{c.compras > 1 ? 's' : ''} · ticket {moeda(c.ticket)} · última {dataBR(c.ultima)}
                  </span>
                </span>
                <strong className="qtd">{curto(c.total)}</strong>
              </li>
            ))}
          </ol>
          {noPeriodo.length > 30 && (
            <button className="botao mini" onClick={() => setTodas((t) => !t)}>
              {todas ? 'Mostrar só as 30 primeiras' : `Ver as ${noPeriodo.length}`}
            </button>
          )}
        </div>
      )}

      {ver === 'sumidas' && (
        <div className="cartao">
          <div className="segmentos" style={{ marginBottom: 10 }}>
            {[3, 6, 12].map((m) => (
              <button key={m} className={meses === m ? 'ativo' : ''} onClick={() => setMeses(m)}>
                {m} meses
              </button>
            ))}
          </div>
          <p className="discreto pequeno">
            Clientes que não compram há {meses} meses ou mais, das que mais compraram para as que menos. A mensagem do WhatsApp muda em{' '}
            <Link to="/configuracoes">Ajustes</Link>.
          </p>
          <ul className="lista-receber">
            {sumidas.map((c) => (
              <li key={c.cliente_id}>
                <span className="res-texto">
                  <Link to={`/clientes/${c.cliente_id}`}>{c.nome}</Link>
                  <span className="discreto pequeno">
                    última {dataBR(c.ultima)} · {c.compras_total} compra{c.compras_total > 1 ? 's' : ''} · {moeda(c.total_geral)}
                  </span>
                </span>
                {c.telefone ? (
                  <a className="botao mini whatsapp" href={linkMsg(c)} target="_blank" rel="noreferrer">
                    WhatsApp
                  </a>
                ) : (
                  <span className="discreto pequeno">sem telefone</span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
