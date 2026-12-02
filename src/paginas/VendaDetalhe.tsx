import { useLiveQuery } from 'dexie-react-hooks';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Assinatura } from '../componentes/Assinatura';
import { CorrigirVenda } from '../componentes/CorrigirVenda';
import { useEstadoSinc } from '../componentes/StatusSinc';
import { buscarVendaServidor } from '../lib/correcoes';
import { formatarMoeda } from '../lib/formato';
import { db, type VendaLocal } from '../lib/local';
import { salvarAssinatura } from '../lib/sincronizacao';
import { descreverPagamento, linkWhatsApp, mensagemWhatsApp, rotuloVenda } from '../lib/venda';
import { SeloSituacao } from './Vendas';

export function VendaDetalhe() {
  const { id } = useParams();
  const local = useLiveQuery(() => db.vendas.get(id!).then((v) => v ?? null), [id]);
  const cfg = useLiveQuery(() => db.config.get(1), []);
  const sinc = useEstadoSinc();
  // Venda de outro aparelho (ou estado atual no servidor: cancelada, editada).
  const [servidor, setServidor] = useState<VendaLocal | null | undefined>(undefined);
  const [erroServidor, setErroServidor] = useState<string | null>(null);
  const carregarServidor = useCallback(async () => {
    if (!id || !navigator.onLine) return;
    try {
      setServidor(await buscarVendaServidor(id));
    } catch (e) {
      setErroServidor((e as Error).message);
      setServidor(null);
    }
  }, [id]);
  useEffect(() => {
    if (local === undefined) return;
    if (local && local.situacao !== 'enviada') return;
    void carregarServidor();
  }, [local, carregarServidor, sinc.online]);
  const venda: VendaLocal | null | undefined = useMemo(() =>
    local === undefined
      ? undefined
      : local
        ? servidor
          ? {
              ...local,
              cancelada: servidor.cancelada ?? local.cancelada ?? null,
              substitui: servidor.substitui ?? local.substitui ?? null,
              substituida_por: servidor.substituida_por ?? local.substituida_por ?? null,
              credito_usado: servidor.credito_usado ?? local.credito_usado,
            }
          : local
        : servidor === undefined && sinc.online
          ? undefined
          : servidor,
    [local, servidor, sinc.online]);
  const [assinando, setAssinando] = useState(false);
  const [gerando, setGerando] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [prontos, setProntos] = useState<{ comprovante?: Blob; promissoria?: Blob }>({});

  // Deixa os PDFs prontos ao abrir a tela: no iPhone, a folha de compartilhar
  // só abre se for chamada logo depois do toque, sem espera para gerar o arquivo.
  useEffect(() => {
    if (!venda) return;
    let ativo = true;
    setProntos({});
    void (async () => {
      try {
        const { gerarComprovante, gerarPromissorias } = await import('../lib/pdf');
        const comprovante = await gerarComprovante(venda, cfg);
        const promissoria =
          venda.forma_pagamento === 'crediario' && venda.parcelas.some((p) => !p.paga)
            ? await gerarPromissorias(venda, cfg)
            : undefined;
        if (ativo) setProntos({ comprovante, promissoria });
      } catch {
        /* gera na hora do toque */
      }
    })();
    return () => {
      ativo = false;
    };
  }, [venda, cfg]);

  if (venda === undefined) return <p className="discreto">Carregando…</p>;
  if (!venda)
    return (
      <p className="erro">
        {erroServidor ?? (sinc.online ? 'Venda não encontrada.' : 'Venda não encontrada neste aparelho. Abra com internet para ver as vendas de outros aparelhos.')}
      </p>
    );

  const crediario = venda.forma_pagamento === 'crediario';
  const temPromissoria = crediario && venda.parcelas.some((p) => !p.paga);
  const nomeArquivo = (tipo: string) => `${tipo}-${venda.numero ?? venda.codigo}.pdf`;

  async function pdf(tipo: 'comprovante' | 'promissoria') {
    if (!venda) return;
    setErro(null);
    setGerando(tipo);
    try {
      // Carregado sob demanda (o jsPDF é grande); o service worker guarda para uso offline.
      const { compartilharArquivo, gerarComprovante, gerarPromissorias } = await import('../lib/pdf');
      const blob =
        prontos[tipo] ?? (tipo === 'comprovante' ? await gerarComprovante(venda, cfg) : await gerarPromissorias(venda, cfg));
      await compartilharArquivo(blob, nomeArquivo(tipo));
    } catch (e) {
      setErro(`Não foi possível gerar o PDF: ${(e as Error).message}`);
    } finally {
      setGerando(null);
    }
  }

  return (
    <section className="venda-detalhe">
      {assinando && (
        <Assinatura
          onCancelar={() => setAssinando(false)}
          onSalvar={async (png) => {
            await salvarAssinatura(venda.id, png);
            setAssinando(false);
          }}
        />
      )}

      <Link to="/vendas" className="voltar">
        ← Vendas
      </Link>
      <div className="cabecalho-pagina">
        <h1>{rotuloVenda(venda)}</h1>
        <SeloSituacao situacao={venda.situacao} avisos={venda.avisos.length} />
      </div>

      {venda.cancelada && (
        <p className="erro">
          Venda cancelada em {new Date(venda.cancelada.em).toLocaleDateString('pt-BR')}
          {venda.cancelada.motivo ? `: ${venda.cancelada.motivo}` : ''}.
          {venda.substituida_por && (
            <>
              {' '}
              Foi refeita como <Link to={`/vendas/${venda.substituida_por.id}`}>venda nº {venda.substituida_por.numero}</Link>.
            </>
          )}
        </p>
      )}
      {venda.substitui && (
        <p className="discreto pequeno">
          Esta venda substitui a <Link to={`/vendas/${venda.substitui.id}`}>venda nº {venda.substitui.numero}</Link> (editada).
        </p>
      )}
      {venda.situacao === 'pendente' && (
        <p className="status">Venda salva no aparelho. Ela vai para o sistema assim que houver internet.</p>
      )}
      {venda.erro && <p className="erro">Erro no envio: {venda.erro}</p>}
      {venda.avisos.map((a) => (
        <p key={a} className="erro">
          {a}
        </p>
      ))}

      {!venda.cancelada && (
      <div className="acoes-venda">
        {crediario && (
          <button className={`botao ${venda.assinatura ? '' : 'primario'} grande`} onClick={() => setAssinando(true)}>
            {venda.assinatura ? 'Refazer assinatura' : 'Colher assinatura'}
          </button>
        )}
        <button className="botao grande" disabled={!!gerando} onClick={() => pdf('comprovante')}>
          {gerando === 'comprovante' ? 'Gerando…' : 'Comprovante'}
        </button>
        {temPromissoria && (
          <button className="botao grande" disabled={!!gerando} onClick={() => pdf('promissoria')}>
            {gerando === 'promissoria' ? 'Gerando…' : 'Promissórias'}
          </button>
        )}
        <a
          className="botao grande whatsapp"
          href={linkWhatsApp(venda.cliente?.telefone, mensagemWhatsApp(venda, cfg))}
          target="_blank"
          rel="noreferrer"
        >
          WhatsApp
        </a>
        {!crediario && (
          <button className="botao discreto" onClick={() => setAssinando(true)}>
            {venda.assinatura ? 'Refazer assinatura' : 'Assinatura (opcional)'}
          </button>
        )}
      </div>
      )}
      {erro && <p className="erro">{erro}</p>}
      {venda.assinatura && (
        <div className="previa-assinatura">
          <img src={venda.assinatura} alt="Assinatura da cliente" />
        </div>
      )}

      <div className="cartao resumo-venda">
        <p>
          <strong>{venda.cliente?.nome ?? 'Sem cliente'}</strong>
          <span className="discreto"> · {new Date(venda.data).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}</span>
        </p>
        <ul className="itens-resumo">
          {venda.itens.map((i) => (
            <li key={i.id}>
              <span>
                <strong>{i.codigo}</strong> {i.descricao}
                {i.quantidade > 1 && ` (${i.quantidade}x)`}
              </span>
              <span>{formatarMoeda(i.preco_unitario * i.quantidade)}</span>
            </li>
          ))}
        </ul>
        {venda.desconto > 0 && (
          <p className="linha-valor discreto">
            <span>Desconto</span>
            <span>− {formatarMoeda(venda.desconto)}</span>
          </p>
        )}
        <p className="linha-valor total-linha">
          <span>Total</span>
          <strong>{formatarMoeda(venda.total)}</strong>
        </p>
        <p className="discreto">{descreverPagamento(venda)}</p>
        {venda.valor_liquido != null && venda.taxa_percentual != null && (
          <p className="discreto pequeno">
            Você recebe {formatarMoeda(venda.valor_liquido)} (taxa {venda.taxa_percentual.toLocaleString('pt-BR')}%)
          </p>
        )}
        {venda.parcelas.length > 0 && (
          <ul className="lista-parcelas">
            {venda.parcelas.map((p) => (
              <li key={p.id}>
                <span className="discreto">
                  {p.numero}/{p.total_parcelas}
                </span>
                <span>{p.paga ? 'Entrada (paga)' : p.vencimento.split('-').reverse().join('/')}</span>
                <strong>{formatarMoeda(p.valor)}</strong>
              </li>
            ))}
          </ul>
        )}
        {venda.observacoes && <p className="discreto">Obs.: {venda.observacoes}</p>}
      </div>

      <CorrigirVenda venda={venda} aoMudar={() => void carregarServidor()} />

      <div className="centro">
        <Link to="/vender" className="botao primario grande">
          + Nova venda
        </Link>
      </div>
    </section>
  );
}
