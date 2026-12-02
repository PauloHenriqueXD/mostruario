import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { formatarMoeda } from '../lib/formato';
import { db } from '../lib/local';
import { descreverLinha, linkWhatsAppPagamento, nomeFormaRecebimento } from '../lib/recebimento';
import { SeloSituacao } from './Vendas';

/** Pagamento recebido neste aparelho: recibo em PDF e WhatsApp. */
export function PagamentoDetalhe() {
  const { id } = useParams();
  const pag = useLiveQuery(() => db.pagamentos.get(id!), [id]);
  const cfg = useLiveQuery(() => db.config.get(1), []);
  const [recibo, setRecibo] = useState<Blob | null>(null);
  const [gerando, setGerando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  // PDF pronto antes do toque (o iPhone só abre a folha de compartilhar logo depois do toque).
  useEffect(() => {
    if (!pag) return;
    let ativo = true;
    setRecibo(null);
    void (async () => {
      try {
        const { gerarReciboPagamento } = await import('../lib/pdf');
        const b = await gerarReciboPagamento(pag, cfg);
        if (ativo) setRecibo(b);
      } catch {
        /* gera na hora do toque */
      }
    })();
    return () => {
      ativo = false;
    };
  }, [pag, cfg]);

  if (pag === undefined) return <p className="discreto">Carregando…</p>;
  if (!pag) return <p className="erro">Pagamento não encontrado neste aparelho.</p>;

  async function pdf() {
    if (!pag) return;
    setErro(null);
    setGerando(true);
    try {
      const { compartilharArquivo, gerarReciboPagamento } = await import('../lib/pdf');
      await compartilharArquivo(recibo ?? (await gerarReciboPagamento(pag, cfg)), `recibo-${pag.codigo}.pdf`);
    } catch (e) {
      setErro(`Não foi possível gerar o PDF: ${(e as Error).message}`);
    } finally {
      setGerando(false);
    }
  }

  return (
    <section className="venda-detalhe">
      <Link to={`/clientes/${pag.cliente_id}`} className="voltar">
        ← {pag.cliente.nome}
      </Link>
      <div className="cabecalho-pagina">
        <h1>Pagamento recebido</h1>
        <SeloSituacao situacao={pag.situacao} avisos={pag.avisos.length} />
      </div>

      {pag.desfeito && <p className="erro">Este pagamento foi desfeito no PC.</p>}
      {pag.situacao === 'pendente' && (
        <p className="status">Pagamento salvo no aparelho. Ele vai para o sistema assim que houver internet.</p>
      )}
      {pag.erro && <p className="erro">Erro no envio: {pag.erro}</p>}
      {pag.avisos.map((a) => (
        <p key={a} className="erro">
          {a}
        </p>
      ))}

      <div className="acoes-venda">
        <button className="botao grande" disabled={gerando} onClick={() => void pdf()}>
          {gerando ? 'Gerando…' : 'Recibo'}
        </button>
        <a
          className="botao grande whatsapp"
          href={linkWhatsAppPagamento(pag, cfg?.nome_loja || 'Minha Loja')}
          target="_blank"
          rel="noreferrer"
        >
          WhatsApp
        </a>
      </div>
      {erro && <p className="erro">{erro}</p>}

      <div className="cartao resumo-venda">
        <p>
          <strong>{pag.cliente.nome}</strong>
          <span className="discreto"> · {new Date(pag.data).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}</span>
        </p>
        <p className="linha-valor total-linha">
          <span>Recebido · {nomeFormaRecebimento(pag.forma)}</span>
          <strong>{formatarMoeda(pag.valor)}</strong>
        </p>
        {((pag.multa ?? 0) > 0 || (pag.juros ?? 0) > 0) && (
          <p className="linha-valor discreto">
            <span>Inclui multa e juros por atraso</span>
            <span>
              {formatarMoeda(pag.multa ?? 0)} + {formatarMoeda(pag.juros ?? 0)}
            </span>
          </p>
        )}
        {(pag.encargos_dispensados ?? 0) > 0 && (
          <p className="linha-valor discreto">
            <span>Multa e juros dispensados</span>
            <span>{formatarMoeda(pag.encargos_dispensados)}</span>
          </p>
        )}
        {pag.desconto > 0 && (
          <p className="linha-valor discreto">
            <span>Desconto na quitação</span>
            <span>{formatarMoeda(pag.desconto)}</span>
          </p>
        )}
        <ul className="itens-resumo">
          {pag.itens.map((i) => (
            <li key={i.id}>
              <span>{i.rotulo}</span>
              <span className="discreto">{descreverLinha({ ...i, saldo: i.saldo_antes })}</span>
            </li>
          ))}
        </ul>
        <p className="linha-valor">
          <span>Fica em aberto</span>
          <strong>{formatarMoeda(pag.saldo_restante)}</strong>
        </p>
        {pag.observacoes && <p className="discreto">Obs.: {pag.observacoes}</p>}
      </div>
    </section>
  );
}
