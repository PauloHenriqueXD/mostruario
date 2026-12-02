import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useConfirmacao } from '../componentes/Confirmacao';
import { diasAtraso } from '../lib/cobranca';
import { CAMPOS_CONTA, FORMAS_CONTA, nomeFormaConta, normalizarConta, saldoConta, type Conta, type PagamentoConta } from '../lib/contas';
import { formatarMoeda, hojeISO, lerMoeda, moedaParaCampo } from '../lib/formato';
import { sincronizar } from '../lib/sincronizacao';
import { mensagemErro, supabase } from '../lib/supabase';

function dataBR(iso: string) {
  return iso.slice(0, 10).split('-').reverse().join('/');
}

/** Uma conta a pagar: pagar (total ou parcial), editar, cancelar, desfazer pagamento. */
export function ContaDetalhe() {
  const { id } = useParams();
  const [confirmar, dialogo] = useConfirmacao();
  const [conta, setConta] = useState<Conta | null>(null);
  const [pagamentos, setPagamentos] = useState<PagamentoConta[]>([]);
  const [erro, setErro] = useState<string | null>(null);
  const [valorTxt, setValorTxt] = useState('');
  const [forma, setForma] = useState('pix');
  const [data, setData] = useState(hojeISO());
  const [ocupado, setOcupado] = useState(false);
  const [motivo, setMotivo] = useState('');
  const [acao, setAcao] = useState<{ tipo: 'desfazer'; id: string } | { tipo: 'cancelar' } | null>(null);

  const carregar = useCallback(async () => {
    const [c, p] = await Promise.all([
      supabase.from('contas_pagar').select(CAMPOS_CONTA).eq('id', id!).single(),
      supabase.from('pagamentos_conta').select('*').eq('conta_id', id!).order('criado_em', { ascending: false }),
    ]);
    if (c.error) return setErro(mensagemErro(c.error));
    const nova = normalizarConta(c.data as unknown as Conta);
    setConta(nova);
    setValorTxt(moedaParaCampo(saldoConta(nova)));
    setPagamentos(((p.data ?? []) as PagamentoConta[]).map((x) => ({ ...x, valor: Number(x.valor) })));
  }, [id]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  if (!navigator.onLine) return <p className="aviso-offline">Abrir a conta precisa de internet.</p>;
  if (erro && !conta) return <p className="erro">{erro}</p>;
  if (!conta) return <p className="discreto">Carregando…</p>;

  const saldo = saldoConta(conta);
  const valor = lerMoeda(valorTxt);
  const atraso = conta.status === 'aberta' ? diasAtraso(conta.vencimento, hojeISO()) : 0;
  const valorOk = valor !== null && !Number.isNaN(valor) && valor > 0 && valor <= saldo + 0.004;

  async function pagar() {
    if (!conta || !valorOk) return;
    setOcupado(true);
    setErro(null);
    const { error } = await supabase.rpc('pagar_conta', {
      p: { id: crypto.randomUUID(), conta_id: conta.id, data, valor, forma },
    });
    setOcupado(false);
    if (error) return setErro(`Não foi possível pagar: ${error.message}`);
    void sincronizar();
    await carregar();
  }

  async function executarAcao() {
    if (!acao || !conta) return;
    if (!motivo.trim()) return setErro('Escreva o motivo.');
    const pergunta = acao.tipo === 'cancelar' ? 'Cancelar esta conta?' : 'Desfazer este pagamento? A conta volta a ter o saldo de antes.';
    if (!(await confirmar(pergunta, { confirmar: acao.tipo === 'cancelar' ? 'Cancelar conta' : 'Desfazer', perigo: true }))) return;
    setOcupado(true);
    setErro(null);
    const { error } =
      acao.tipo === 'cancelar'
        ? await supabase.rpc('cancelar_conta', { p_id: conta.id, p_motivo: motivo.trim() })
        : await supabase.rpc('desfazer_pagamento_conta', { p_id: acao.id, p_motivo: motivo.trim() });
    setOcupado(false);
    if (error) return setErro(error.message);
    setAcao(null);
    setMotivo('');
    void sincronizar();
    await carregar();
  }

  const campoMotivo = (
    <div className="desfazer" style={{ padding: '8px 0 0' }}>
      <input placeholder="Motivo" value={motivo} onChange={(e) => setMotivo(e.target.value)} autoFocus />
      <button className="botao mini" onClick={() => setAcao(null)}>
        Voltar
      </button>
      <button className="botao mini perigo" disabled={ocupado} onClick={() => void executarAcao()}>
        Confirmar
      </button>
    </div>
  );

  return (
    <section className="venda-detalhe">
      {dialogo}
      <Link to="/contas" className="voltar">
        ← Contas a pagar
      </Link>
      <div className="cabecalho-pagina">
        <h1>{conta.descricao}</h1>
        {conta.status !== 'aberta' && (
          <span className={`selo-situacao ${conta.status === 'paga' ? 'enviada' : 'erro-selo'}`}>{conta.status}</span>
        )}
      </div>

      <div className="cartao resumo-venda">
        {conta.fornecedor_id && (
          <p>
            <Link to={`/fornecedores/${conta.fornecedor_id}`}>{conta.fornecedor?.nome ?? 'Fornecedor'}</Link>
          </p>
        )}
        <p className="linha-valor">
          <span>
            {conta.total_parcelas > 1 ? `Parcela ${conta.numero}/${conta.total_parcelas} · ` : ''}venc. {dataBR(conta.vencimento)}
          </span>
          <span>{formatarMoeda(conta.valor)}</span>
        </p>
        {conta.valor_pago > 0 && (
          <p className="linha-valor discreto">
            <span>Já pago</span>
            <span>{formatarMoeda(conta.valor_pago)}</span>
          </p>
        )}
        <p className="linha-valor total-linha">
          <span>Falta pagar</span>
          <strong>{formatarMoeda(saldo)}</strong>
        </p>
        {atraso > 0 && <p className="erro pequeno">{atraso} dia{atraso > 1 ? 's' : ''} de atraso</p>}
        {conta.observacoes && <p className="discreto">Obs.: {conta.observacoes}</p>}
      </div>

      {conta.status === 'aberta' && (
        <div className="bloco">
          <h2>Pagar</h2>
          <div className="linha-busca">
            <input className="campo-valor" inputMode="decimal" value={valorTxt} onChange={(e) => setValorTxt(e.target.value)} />
            <input type="date" className="campo-data" value={data} onChange={(e) => setData(e.target.value)} />
          </div>
          <div className="opcoes" style={{ marginTop: 8 }}>
            {FORMAS_CONTA.map((f) => (
              <button key={f.valor} className={forma === f.valor ? 'ativo' : ''} onClick={() => setForma(f.valor)}>
                {f.rotulo}
              </button>
            ))}
          </div>
          {valor !== null && !valorOk && <p className="erro pequeno">O valor precisa ser maior que zero e até {formatarMoeda(saldo)}.</p>}
          <button className="botao primario grande" style={{ marginTop: 10, width: '100%' }} disabled={!valorOk || ocupado} onClick={() => void pagar()}>
            {ocupado ? 'Salvando…' : valor && valor < saldo - 0.004 ? `Pagar ${formatarMoeda(valor)} (parcial)` : 'Pagar tudo'}
          </button>
        </div>
      )}

      {erro && <p className="erro">{erro}</p>}

      {pagamentos.length > 0 && (
        <>
          <h2>Pagamentos</h2>
          <ul className="lista-vendas">
            {pagamentos.map((p) => (
              <li key={p.id}>
                <div className="linha-historico">
                  <span className="res-texto">
                    <strong className={p.ativo ? '' : 'riscado'}>
                      {formatarMoeda(p.valor)} · {nomeFormaConta(p.forma)}
                    </strong>
                    <span className="discreto">{dataBR(p.data)}</span>
                    {!p.ativo && <span className="erro-texto pequeno">Desfeito: {p.desfeito_motivo}</span>}
                  </span>
                </div>
                {p.ativo && (
                  <div className="desfazer">
                    {acao?.tipo === 'desfazer' && acao.id === p.id ? (
                      campoMotivo
                    ) : (
                      <button className="botao mini discreto" onClick={() => setAcao({ tipo: 'desfazer', id: p.id })}>
                        Desfazer pagamento
                      </button>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </>
      )}

      {conta.status === 'aberta' && (
        <div className="acoes-conta">
          <Link to={`/contas/${conta.id}/editar`} className="botao">
            Editar
          </Link>
          {pagamentos.every((p) => !p.ativo) &&
            (acao?.tipo === 'cancelar' ? (
              campoMotivo
            ) : (
              <button className="botao discreto" onClick={() => setAcao({ tipo: 'cancelar' })}>
                Cancelar conta
              </button>
            ))}
        </div>
      )}
    </section>
  );
}
