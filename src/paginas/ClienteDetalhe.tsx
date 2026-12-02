import { useLiveQuery } from 'dexie-react-hooks';
import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { BlocoImportado } from '../componentes/BlocoImportado';
import { useConfirmacao } from '../componentes/Confirmacao';
import { useEstadoSinc } from '../componentes/StatusSinc';
import { formatarMoeda, hojeISO } from '../lib/formato';
import { db, saldoParcela, type FormaRecebimento } from '../lib/local';
import { encargosEmAberto, nomeFormaRecebimento, parcelasParaReceber, rotuloParcela, totalAberto } from '../lib/recebimento';
import { sincronizar } from '../lib/sincronizacao';
import { supabase } from '../lib/supabase';
import { linkWhatsApp } from '../lib/venda';
import { SeloSituacao } from './Vendas';

interface PagamentoServidor {
  id: string;
  data: string;
  valor: number;
  desconto: number;
  forma: FormaRecebimento | 'link';
  ativo: boolean;
  desfeito_motivo: string | null;
  origem: string;
  recebimentos: { valor: number; desconto: number; parcela: { numero: number; total_parcelas: number; venda: { numero: number } | null } | null }[];
}

function dataBR(iso: string) {
  return new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
}

export function ClienteDetalhe() {
  const { id } = useParams();
  const cliente = useLiveQuery(() => db.clientes.get(id!), [id]);
  const parcelas = useLiveQuery(() => db.parcelas.where('cliente_id').equals(id!).toArray(), [id]);
  const locais = useLiveQuery(() => db.pagamentos.where('cliente_id').equals(id!).reverse().sortBy('data'), [id]);
  const credito = useLiveQuery(() => db.creditos.get(id!).then((c) => c?.saldo ?? 0), [id]);
  const sinc = useEstadoSinc();
  const [confirmar, dialogo] = useConfirmacao();
  const [historico, setHistorico] = useState<PagamentoServidor[] | null>(null);
  const [desfazendo, setDesfazendo] = useState<string | null>(null);
  const [motivo, setMotivo] = useState('');
  const [erro, setErro] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);

  const carregarHistorico = useCallback(async () => {
    if (!navigator.onLine || !id) return;
    const { data, error } = await supabase
      .from('pagamentos')
      .select(
        'id, data, valor, desconto, forma, ativo, desfeito_motivo, origem, recebimentos(valor, desconto, parcela:parcelas(numero, total_parcelas, venda:vendas(numero)))',
      )
      .eq('cliente_id', id)
      .order('data', { ascending: false })
      .limit(50);
    if (!error) setHistorico(data as unknown as PagamentoServidor[]);
  }, [id]);

  useEffect(() => {
    void carregarHistorico();
  }, [carregarHistorico, sinc.ultimaSinc]);

  if (cliente === undefined || parcelas === undefined) return <p className="discreto">Carregando…</p>;
  if (!cliente) return <p className="erro">Cliente não encontrada neste aparelho.</p>;

  const hoje = hojeISO();
  const abertas = parcelasParaReceber(parcelas);
  const aConferir = parcelas.filter((p) => p.status === 'a_conferir');
  const saldo = totalAberto(parcelas);
  const encargos = encargosEmAberto(abertas, hoje);
  const vencido = abertas.filter((p) => p.vencimento < hoje).reduce((s, p) => s + saldoParcela(p), 0);

  // Histórico: os do servidor + os deste aparelho ainda não enviados.
  const idsServidor = new Set((historico ?? []).map((h) => h.id));
  const soLocais = (locais ?? []).filter((p) => !idsServidor.has(p.id));
  const locaisPorId = new Map((locais ?? []).map((p) => [p.id, p]));

  async function desfazer(pagId: string) {
    setErro(null);
    if (!motivo.trim()) {
      setErro('Escreva o motivo para desfazer.');
      return;
    }
    if (!(await confirmar('Desfazer este pagamento inteiro? As parcelas voltam a ter o saldo de antes.', { confirmar: 'Desfazer', perigo: true })))
      return;
    setOcupado(true);
    const { error } = await supabase.rpc('desfazer_pagamento', { p_id: pagId, p_motivo: motivo.trim() });
    setOcupado(false);
    if (error) {
      setErro(`Não foi possível desfazer: ${error.message}`);
      return;
    }
    if (locaisPorId.has(pagId)) await db.pagamentos.update(pagId, { desfeito: true });
    setDesfazendo(null);
    setMotivo('');
    await sincronizar();
    await carregarHistorico();
  }

  return (
    <section className="venda-detalhe">
      {dialogo}
      <Link to="/clientes" className="voltar">
        ← Clientes
      </Link>
      <div className="cabecalho-pagina">
        <h1>{cliente.nome}</h1>
      </div>
      <p className="discreto" style={{ marginTop: -8 }}>
        {[cliente.apelido, cliente.telefone].filter(Boolean).join(' · ')}
        {cliente.telefone && (
          <>
            {' · '}
            <a href={linkWhatsApp(cliente.telefone, '')} target="_blank" rel="noreferrer">
              WhatsApp
            </a>
          </>
        )}
      </p>

      <div className="cartao resumo-venda">
        <p className="linha-valor total-linha" style={{ borderTop: 0, paddingTop: 0 }}>
          <span>Saldo em aberto</span>
          <strong>{formatarMoeda(saldo)}</strong>
        </p>
        {vencido > 0.004 && (
          <p className="erro pequeno">
            Vencido: {formatarMoeda(vencido)}
            {encargos.total > 0 && ` · com multa e juros hoje: ${formatarMoeda(saldo + encargos.total)}`}
          </p>
        )}
        {abertas.length > 0 ? (
          <ul className="lista-receber">
            {abertas.map((p) => {
              const s = saldoParcela(p);
              return (
                <li key={p.id} className={p.vencimento < hoje ? 'vencida' : ''}>
                  <span>{rotuloParcela(p)}</span>
                  <span className="res-lado">
                    <strong>{formatarMoeda(s)}</strong>
                    {s < p.valor - 0.004 && <span className="discreto pequeno">de {formatarMoeda(p.valor)}</span>}
                  </span>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="discreto">Nenhuma parcela em aberto.</p>
        )}
        {aConferir.length > 0 && (
          <p className="aviso-offline pequeno">
            {aConferir.length} parcela{aConferir.length > 1 ? 's' : ''} importada{aConferir.length > 1 ? 's' : ''} do sistema antigo
            ainda a conferir ({formatarMoeda(aConferir.reduce((s, p) => s + saldoParcela(p), 0))}). Elas não entram no Receber.
          </p>
        )}
      </div>

      {(credito ?? 0) > 0.004 && (
        <p className="status pequeno" style={{ marginTop: 10 }}>
          Crédito da cliente: <strong>{formatarMoeda(credito)}</strong> · usa na próxima venda ou nas parcelas.
        </p>
      )}

      <BlocoImportado clienteId={cliente.id} />

      <div className="centro">
        {abertas.length > 0 && (
          <Link to={`/clientes/${cliente.id}/receber`} className="botao primario grande">
            Receber
          </Link>
        )}
        {sinc.online && (abertas.length > 0 || (credito ?? 0) > 0.004) && (
          <Link to={`/clientes/${cliente.id}/corrigir`} className="botao grande" style={{ marginLeft: 8 }}>
            Corrigir parcelas
          </Link>
        )}
      </div>

      <h2>Pagamentos</h2>
      {!sinc.online && <p className="aviso-offline pequeno">Sem internet: mostrando só os pagamentos feitos neste aparelho.</p>}
      {erro && <p className="erro">{erro}</p>}
      <ul className="lista-vendas">
        {soLocais.map((p) => (
          <li key={p.id}>
            <Link to={`/pagamentos/${p.id}`}>
              <span className="res-texto">
                <strong>{formatarMoeda(p.valor)} · {nomeFormaRecebimento(p.forma)}</strong>
                <span className="discreto">{dataBR(p.data)} · {p.itens.length} parcela{p.itens.length > 1 ? 's' : ''}</span>
              </span>
              <span className="res-lado">
                <SeloSituacao situacao={p.situacao} avisos={p.avisos.length} />
              </span>
            </Link>
          </li>
        ))}
        {(historico ?? []).map((h) => {
          const local = locaisPorId.get(h.id);
          const conteudo = (
            <>
              <span className="res-texto">
                <strong className={h.ativo ? '' : 'riscado'}>
                  {formatarMoeda(Number(h.valor))} · {h.forma === 'link' ? 'Link' : nomeFormaRecebimento(h.forma)}
                  {Number(h.desconto) > 0 && ` (+ desconto ${formatarMoeda(Number(h.desconto))})`}
                </strong>
                <span className="discreto">
                  {dataBR(h.data)} ·{' '}
                  {h.recebimentos
                    .map((r) => (r.parcela ? `${r.parcela.venda ? `nº ${r.parcela.venda.numero} ` : ''}${r.parcela.numero}/${r.parcela.total_parcelas}` : '?'))
                    .join(', ')}
                </span>
                {!h.ativo && <span className="erro-texto pequeno">Desfeito: {h.desfeito_motivo}</span>}
              </span>
              {local && (
                <span className="res-lado">
                  <SeloSituacao situacao={local.situacao} avisos={local.avisos.length} />
                </span>
              )}
            </>
          );
          return (
            <li key={h.id}>
              {local ? <Link to={`/pagamentos/${h.id}`}>{conteudo}</Link> : <div className="linha-historico">{conteudo}</div>}
              {h.ativo && sinc.online && (
                <div className="desfazer">
                  {desfazendo === h.id ? (
                    <>
                      <input
                        placeholder="Motivo (ex.: lançado em dobro)"
                        value={motivo}
                        onChange={(e) => setMotivo(e.target.value)}
                        autoFocus
                      />
                      <button className="botao mini" onClick={() => setDesfazendo(null)}>
                        Cancelar
                      </button>
                      <button className="botao mini perigo" disabled={ocupado} onClick={() => void desfazer(h.id)}>
                        {ocupado ? 'Desfazendo…' : 'Desfazer'}
                      </button>
                    </>
                  ) : (
                    <button
                      className="botao mini discreto"
                      onClick={() => {
                        setDesfazendo(h.id);
                        setMotivo('');
                        setErro(null);
                      }}
                    >
                      Desfazer pagamento
                    </button>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {historico && historico.length === 0 && soLocais.length === 0 && <p className="discreto">Nenhum pagamento registrado.</p>}
    </section>
  );
}
