import { useLiveQuery } from 'dexie-react-hooks';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useConfirmacao } from '../componentes/Confirmacao';
import { useEstadoSinc } from '../componentes/StatusSinc';
import { corrigir } from '../lib/correcoes';
import { formatarMoeda, hojeISO, lerMoeda, moedaParaCampo } from '../lib/formato';
import { db } from '../lib/local';
import { supabase } from '../lib/supabase';
import { arred, calcularParcelas, somarMeses } from '../lib/venda';

interface ParcelaServidor {
  id: string;
  venda_id: string | null;
  numero: number;
  total_parcelas: number;
  vencimento: string;
  valor: number;
  valor_pago: number;
  desconto: number;
  origem: string;
  renegociacao_id: string | null;
  venda: { numero: number } | null;
}

interface MovCredito {
  id: string;
  valor: number;
  tipo: string;
  descricao: string;
  criado_em: string;
}

interface Renegociacao {
  id: string;
  criado_em: string;
  motivo: string;
  valor_depois: { total: number; novas: unknown[] };
}

const saldo = (p: ParcelaServidor) => arred(Number(p.valor) - Number(p.valor_pago) - Number(p.desconto));
const dataBR = (iso: string) => iso.slice(0, 10).split('-').reverse().join('/');

function rotulo(p: ParcelaServidor) {
  const origem = p.venda
    ? `Venda nº ${p.venda.numero}`
    : p.origem === 'renegociacao'
      ? 'Renegociação'
      : 'Saldo anterior';
  return `${origem} · ${p.numero}/${p.total_parcelas}`;
}

type Painel = null | { tipo: 'ajustar'; id: string } | { tipo: 'renegociar' } | { tipo: 'perdoar' } | { tipo: 'usar' } | { tipo: 'devolver' };

/**
 * Correções nas parcelas e no crédito de uma cliente (só online):
 * ajustar valor/vencimento, renegociar o saldo, perdoar a dívida, usar ou
 * devolver o crédito. Cada uma pede motivo e fica no Histórico de ajustes.
 */
export function CorrigirParcelas() {
  const { id } = useParams();
  const cliente = useLiveQuery(() => db.clientes.get(id!), [id]);
  const cfg = useLiveQuery(() => db.config.get(1), []);
  const sinc = useEstadoSinc();
  const [confirmar, dialogo] = useConfirmacao();
  const [parcelas, setParcelas] = useState<ParcelaServidor[] | null>(null);
  const [credito, setCredito] = useState<MovCredito[] | null>(null);
  const [renegs, setRenegs] = useState<Renegociacao[]>([]);
  const [painel, setPainel] = useState<Painel>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [feito, setFeito] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [desfazendo, setDesfazendo] = useState<string | null>(null);

  // campos dos painéis
  const [motivo, setMotivo] = useState('');
  const [valorTxt, setValorTxt] = useState('');
  const [vencimento, setVencimento] = useState('');
  const [escolhidas, setEscolhidas] = useState<Set<string>>(new Set());
  const [qtd, setQtd] = useState(3);
  const [primeiro, setPrimeiro] = useState(somarMeses(hojeISO(), 1));

  const carregar = useCallback(async () => {
    if (!id || !navigator.onLine) return;
    const [p, c, r] = await Promise.all([
      supabase
        .from('parcelas')
        .select('id, venda_id, numero, total_parcelas, vencimento, valor, valor_pago, desconto, origem, renegociacao_id, venda:vendas(numero)')
        .eq('cliente_id', id)
        .eq('status', 'aberta')
        .order('vencimento'),
      supabase.from('creditos_cliente').select('id, valor, tipo, descricao, criado_em').eq('cliente_id', id).eq('ativo', true).order('criado_em', { ascending: false }),
      supabase
        .from('ajustes')
        .select('id, criado_em, motivo, valor_depois')
        .eq('registro_id', id)
        .like('motivo', 'Renegociação:%')
        .order('criado_em', { ascending: false })
        .limit(10),
    ]);
    if (p.error) {
      setErro(p.error.message);
      return;
    }
    setParcelas((p.data as unknown as ParcelaServidor[]).filter((x) => saldo(x) > 0.004));
    setCredito(c.error ? [] : (c.data as MovCredito[]));
    if (!r.error) {
      // Só as renegociações que ainda têm parcelas ativas
      const lista = r.data as Renegociacao[];
      const ids = lista.map((x) => x.id);
      const { data: ativas } = ids.length
        ? await supabase.from('parcelas').select('renegociacao_id').in('renegociacao_id', ids).neq('status', 'cancelada')
        : { data: [] };
      const vivas = new Set((ativas ?? []).map((x: { renegociacao_id: string }) => x.renegociacao_id));
      setRenegs(lista.filter((x) => vivas.has(x.id)));
    }
  }, [id]);

  useEffect(() => {
    void carregar();
  }, [carregar, sinc.online]);

  const saldoTotal = useMemo(() => arred((parcelas ?? []).reduce((s, p) => s + saldo(p), 0)), [parcelas]);
  const saldoCredito = arred((credito ?? []).reduce((s, c) => s + Number(c.valor), 0));
  const saldoEscolhido = arred((parcelas ?? []).filter((p) => escolhidas.has(p.id)).reduce((s, p) => s + saldo(p), 0));
  const valor = lerMoeda(valorTxt);

  const novas = useMemo(() => {
    if (painel?.tipo !== 'renegociar' || !valor || valor <= 0) return [];
    return calcularParcelas(valor, 0, qtd, primeiro, hojeISO(), 'pix');
  }, [painel, valor, qtd, primeiro]);

  if (!cliente) return <p className="discreto">Carregando…</p>;

  function abrir(p: Painel) {
    setPainel(p);
    setErro(null);
    setFeito(null);
    setMotivo('');
    if (!p) return;
    if (p.tipo === 'ajustar') {
      const par = parcelas?.find((x) => x.id === p.id);
      setValorTxt(par ? moedaParaCampo(Number(par.valor)) : '');
      setVencimento(par?.vencimento ?? '');
    } else if (p.tipo === 'renegociar') {
      setEscolhidas(new Set((parcelas ?? []).map((x) => x.id)));
      setValorTxt(moedaParaCampo(saldoTotal));
      setQtd(3);
      setPrimeiro(somarMeses(hojeISO(), 1));
    } else if (p.tipo === 'perdoar') {
      setValorTxt(moedaParaCampo(saldoTotal));
    } else if (p.tipo === 'usar') {
      setValorTxt(moedaParaCampo(Math.min(saldoCredito, saldoTotal)));
    } else if (p.tipo === 'devolver') {
      setValorTxt(moedaParaCampo(saldoCredito));
    }
  }

  async function executar(pergunta: string, acao: () => Promise<unknown>, sucesso: string) {
    setErro(null);
    if (!motivo.trim() && painel?.tipo !== 'usar') return setErro('Escreva o motivo.');
    if (!(await confirmar(pergunta, { confirmar: 'Confirmar' }))) return;
    setOcupado(true);
    try {
      await acao();
      setFeito(sucesso);
      setPainel(null);
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    } finally {
      setOcupado(false);
    }
  }

  const camposMotivo = (exemplo: string) => (
    <input placeholder={`Motivo (ex.: ${exemplo})`} value={motivo} onChange={(e) => setMotivo(e.target.value)} />
  );

  const botoesPainel = (rotulo: string, acao: () => void) => (
    <div className="acoes">
      <button className="botao discreto" onClick={() => abrir(null)}>
        Voltar
      </button>
      <button className="botao primario" disabled={ocupado} onClick={acao}>
        {ocupado ? 'Gravando…' : rotulo}
      </button>
    </div>
  );

  return (
    <section className="venda-detalhe">
      {dialogo}
      <Link to={`/clientes/${cliente.id}`} className="voltar">
        ← {cliente.nome}
      </Link>
      <div className="cabecalho-pagina">
        <h1>Corrigir parcelas</h1>
      </div>
      {!sinc.online && <p className="aviso-offline">Correções precisam de internet.</p>}
      {feito && <p className="status">{feito}</p>}
      {erro && !painel && <p className="erro">{erro}</p>}

      {/* ---------------------------------------------- Crédito */}
      {credito && (saldoCredito > 0.004 || credito.length > 0) && (
        <div className="cartao bloco-importado">
          <div className="cabecalho-importado">
            <h3>Crédito da cliente</h3>
            <strong>{formatarMoeda(saldoCredito)}</strong>
          </div>
          <ul className="lista-receber">
            {credito.slice(0, 8).map((c) => (
              <li key={c.id}>
                <span className="res-texto">
                  <span>{c.descricao}</span>
                  <span className="discreto pequeno">{new Date(c.criado_em).toLocaleDateString('pt-BR')}</span>
                </span>
                <strong className={Number(c.valor) < 0 ? 'erro-texto' : ''}>{formatarMoeda(Number(c.valor))}</strong>
              </li>
            ))}
          </ul>
          {saldoCredito > 0.004 && painel?.tipo !== 'usar' && painel?.tipo !== 'devolver' && (
            <div className="acoes-importado">
              {saldoTotal > 0 && (
                <button className="botao primario" onClick={() => abrir({ tipo: 'usar' })}>
                  Usar nas parcelas
                </button>
              )}
              <button className="botao" onClick={() => abrir({ tipo: 'devolver' })}>
                Devolvi em dinheiro
              </button>
            </div>
          )}
          {(painel?.tipo === 'usar' || painel?.tipo === 'devolver') && (
            <div className="formulario-conta" style={{ marginTop: 10 }}>
              <label>
                Valor
                <input inputMode="decimal" value={valorTxt} onFocus={(e) => e.target.select()} onChange={(e) => setValorTxt(e.target.value)} />
              </label>
              {painel.tipo === 'devolver' ? camposMotivo('devolvi no Pix') : camposMotivo('opcional')}
              {erro && <p className="erro pequeno">{erro}</p>}
              {botoesPainel(painel.tipo === 'usar' ? 'Abater das parcelas' : 'Registrar devolução', () => {
                if (!valor || valor <= 0) return setErro('Valor inválido.');
                if (valor > saldoCredito + 0.004) return setErro(`O valor passa do crédito (${formatarMoeda(saldoCredito)}).`);
                if (painel.tipo === 'usar' && valor > saldoTotal + 0.004)
                  return setErro(`O valor passa do que está em aberto (${formatarMoeda(saldoTotal)}).`);
                if (painel.tipo === 'usar')
                  void executar(
                    `Abater ${formatarMoeda(valor)} do crédito nas parcelas (da mais antiga para a mais nova)?`,
                    () => corrigir('usar_credito_parcelas', { p: { id: crypto.randomUUID(), cliente_id: cliente.id, valor, motivo: motivo.trim() } }),
                    `${formatarMoeda(valor)} do crédito abatidos das parcelas.`,
                  );
                else
                  void executar(
                    `Registrar que você devolveu ${formatarMoeda(valor)} de crédito à cliente?`,
                    () => corrigir('devolver_credito', { p_cliente: cliente.id, p_valor: valor, p_motivo: motivo.trim() }),
                    'Devolução registrada.',
                  );
              })}
            </div>
          )}
        </div>
      )}

      {/* ---------------------------------------------- Parcelas */}
      <div className="cartao resumo-venda" style={{ marginTop: 12 }}>
        <p className="linha-valor total-linha" style={{ borderTop: 0, paddingTop: 0 }}>
          <span>Em aberto</span>
          <strong>{formatarMoeda(saldoTotal)}</strong>
        </p>
        {parcelas === null && sinc.online && <p className="discreto">Carregando…</p>}
        {parcelas && parcelas.length === 0 && <p className="discreto">Nenhuma parcela em aberto.</p>}
        <ul className="lista-receber">
          {parcelas?.map((p) => (
            <li key={p.id} className="parcela-corrigir">
              <div className="linha-parcela">
                <span className="res-texto">
                  <span>{rotulo(p)}</span>
                  <span className="discreto pequeno">
                    venc. {dataBR(p.vencimento)}
                    {Number(p.valor_pago) + Number(p.desconto) > 0 && ` · pago ${formatarMoeda(Number(p.valor_pago) + Number(p.desconto))} de ${formatarMoeda(Number(p.valor))}`}
                  </span>
                </span>
                <span className="res-lado">
                  <strong>{formatarMoeda(saldo(p))}</strong>
                  {painel?.tipo !== 'ajustar' && painel?.tipo !== 'renegociar' && (
                    <button className="botao mini" onClick={() => abrir({ tipo: 'ajustar', id: p.id })}>
                      Ajustar
                    </button>
                  )}
                  {painel?.tipo === 'renegociar' && (
                    <input
                      type="checkbox"
                      aria-label="Incluir na renegociação"
                      checked={escolhidas.has(p.id)}
                      onChange={(e) => {
                        const n = new Set(escolhidas);
                        if (e.target.checked) n.add(p.id);
                        else n.delete(p.id);
                        setEscolhidas(n);
                        setValorTxt(moedaParaCampo(arred((parcelas ?? []).filter((x) => n.has(x.id)).reduce((s, x) => s + saldo(x), 0))));
                      }}
                    />
                  )}
                </span>
              </div>
              {painel?.tipo === 'ajustar' && painel.id === p.id && (
                <div className="formulario-conta" style={{ marginTop: 8, width: '100%' }}>
                  <div className="grade-campos">
                    <label>
                      Valor da parcela
                      <input inputMode="decimal" value={valorTxt} onFocus={(e) => e.target.select()} onChange={(e) => setValorTxt(e.target.value)} />
                    </label>
                    <label>
                      Vencimento
                      <input type="date" value={vencimento} onChange={(e) => setVencimento(e.target.value)} />
                    </label>
                  </div>
                  {camposMotivo('combinado com a cliente')}
                  {erro && <p className="erro pequeno">{erro}</p>}
                  {botoesPainel('Salvar ajuste', () => {
                    if (!valor || valor <= 0) return setErro('Valor inválido.');
                    void executar(
                      `Mudar a parcela para ${formatarMoeda(valor)}, vencendo em ${dataBR(vencimento)}?`,
                      () => corrigir('ajustar_parcela', { p_id: p.id, p_valor: valor, p_vencimento: vencimento || null, p_motivo: motivo.trim() }),
                      'Parcela ajustada.',
                    );
                  })}
                </div>
              )}
            </li>
          ))}
        </ul>
      </div>

      {parcelas && parcelas.length > 0 && !painel && (
        <div className="acoes-importado">
          <button className="botao" onClick={() => abrir({ tipo: 'renegociar' })}>
            Renegociar saldo
          </button>
          <button className="botao perigo" onClick={() => abrir({ tipo: 'perdoar' })}>
            Perdoar dívida
          </button>
        </div>
      )}

      {painel?.tipo === 'renegociar' && (
        <div className="cartao formulario-conta" style={{ marginTop: 12 }}>
          <h3 style={{ marginTop: 0 }}>Renegociar</h3>
          <p className="discreto pequeno" style={{ margin: 0 }}>
            Marque acima as parcelas que entram ({escolhidas.size} · {formatarMoeda(saldoEscolhido)}). Elas são trocadas por um parcelamento novo.
          </p>
          <label>
            Novo total
            <input inputMode="decimal" value={valorTxt} onFocus={(e) => e.target.select()} onChange={(e) => setValorTxt(e.target.value)} />
          </label>
          {valor != null && !Number.isNaN(valor) && Math.abs(valor - saldoEscolhido) > 0.004 && (
            <p className="discreto pequeno" style={{ margin: 0 }}>
              {valor > saldoEscolhido ? 'Acréscimo' : 'Desconto'} de {formatarMoeda(Math.abs(valor - saldoEscolhido))} sobre o saldo.
            </p>
          )}
          <div className="sub" style={{ margin: 0 }}>
            <span className="rotulo">Parcelas</span>
            <div className="opcoes">
              {Array.from({ length: 12 }, (_, k) => k + 1).map((n) => (
                <button key={n} type="button" className={qtd === n ? 'ativo' : ''} onClick={() => setQtd(n)}>
                  {n}x
                </button>
              ))}
            </div>
          </div>
          <label>
            1º vencimento
            <input type="date" className="campo-data" value={primeiro} onChange={(e) => e.target.value && setPrimeiro(e.target.value)} />
          </label>
          {novas.length > 0 && (
            <ul className="lista-parcelas">
              {novas.map((n) => (
                <li key={n.id}>
                  <span className="discreto">
                    {n.numero}/{n.total_parcelas}
                  </span>
                  <span>{dataBR(n.vencimento)}</span>
                  <strong>{formatarMoeda(n.valor)}</strong>
                </li>
              ))}
            </ul>
          )}
          {camposMotivo('cliente pediu mais prazo')}
          {erro && <p className="erro pequeno">{erro}</p>}
          {botoesPainel('Renegociar', () => {
            if (!escolhidas.size) return setErro('Marque pelo menos uma parcela.');
            if (!valor || valor <= 0 || !novas.length) return setErro('Novo total inválido.');
            const aplicar = cfg?.aplicar_encargos;
            void executar(
              `Trocar ${escolhidas.size} parcela${escolhidas.size > 1 ? 's' : ''} (${formatarMoeda(saldoEscolhido)}) por ${qtd}x, total ${formatarMoeda(valor)}?`,
              () =>
                corrigir('renegociar_parcelas', {
                  p: {
                    id: crypto.randomUUID(),
                    cliente_id: cliente.id,
                    motivo: motivo.trim(),
                    parcelas: [...escolhidas],
                    novas: novas.map((n) => ({ id: n.id, numero: n.numero, total_parcelas: n.total_parcelas, vencimento: n.vencimento, valor: n.valor })),
                    multa_percentual: aplicar ? (cfg?.multa_percentual ?? 0) : 0,
                    juros_mes_percentual: aplicar ? (cfg?.juros_mes_percentual ?? 0) : 0,
                  },
                }),
              'Renegociação feita. As parcelas novas já estão no Receber.',
            );
          })}
        </div>
      )}

      {painel?.tipo === 'perdoar' && (
        <div className="cartao formulario-conta" style={{ marginTop: 12 }}>
          <h3 style={{ marginTop: 0 }}>Perdoar dívida</h3>
          <p className="discreto pequeno" style={{ margin: 0 }}>
            Abate como desconto, da última parcela para a primeira. Para desfazer, use "Desfazer pagamento" na ficha da cliente.
          </p>
          <label>
            Quanto perdoar (em aberto: {formatarMoeda(saldoTotal)})
            <input inputMode="decimal" value={valorTxt} onFocus={(e) => e.target.select()} onChange={(e) => setValorTxt(e.target.value)} />
          </label>
          {camposMotivo('acordo, cliente faleceu…')}
          {erro && <p className="erro pequeno">{erro}</p>}
          {botoesPainel('Perdoar', () => {
            if (!valor || valor <= 0) return setErro('Valor inválido.');
            if (valor > saldoTotal + 0.004) return setErro(`O valor passa do que está em aberto (${formatarMoeda(saldoTotal)}).`);
            void executar(
              `Perdoar ${formatarMoeda(valor)} de ${cliente.nome}?`,
              () => corrigir('perdoar_divida', { p: { id: crypto.randomUUID(), cliente_id: cliente.id, valor, motivo: motivo.trim() } }),
              `${formatarMoeda(valor)} perdoados.`,
            );
          })}
        </div>
      )}

      {renegs.length > 0 && !painel && (
        <>
          <h2 style={{ marginTop: 24 }}>Renegociações</h2>
          <ul className="lista-vendas">
            {renegs.map((r) => (
              <li key={r.id}>
                <div className="linha-historico">
                  <span className="res-texto">
                    <strong>
                      {new Date(r.criado_em).toLocaleDateString('pt-BR')} · {formatarMoeda(Number(r.valor_depois?.total ?? 0))} em{' '}
                      {r.valor_depois?.novas?.length ?? 0}x
                    </strong>
                    <span className="discreto">{r.motivo.replace(/^Renegociação: /, '')}</span>
                  </span>
                </div>
                <div className="desfazer">
                  {desfazendo === r.id ? (
                    <>
                      <input placeholder="Motivo para desfazer" value={motivo} onChange={(e) => setMotivo(e.target.value)} autoFocus />
                      <button className="botao mini" onClick={() => setDesfazendo(null)}>
                        Voltar
                      </button>
                      <button
                        className="botao mini perigo"
                        disabled={ocupado}
                        onClick={() =>
                          void executar(
                            'Desfazer esta renegociação? As parcelas novas são canceladas e as antigas voltam.',
                            () => corrigir('desfazer_renegociacao', { p_id: r.id, p_motivo: motivo.trim() }),
                            'Renegociação desfeita: as parcelas antigas voltaram.',
                          ).then(() => setDesfazendo(null))
                        }
                      >
                        Desfazer
                      </button>
                    </>
                  ) : (
                    <button
                      className="botao mini discreto"
                      onClick={() => {
                        setDesfazendo(r.id);
                        setMotivo('');
                        setErro(null);
                      }}
                    >
                      Desfazer renegociação
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
