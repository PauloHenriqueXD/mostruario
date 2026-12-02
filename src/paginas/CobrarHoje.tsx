import { useLiveQuery } from 'dexie-react-hooks';
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { cadenciaCobranca, linkCobranca, listaCobrar, mensagemCobranca, type ItemCobrar } from '../lib/cobranca';
import { formatarMoeda, hojeISO } from '../lib/formato';
import { db, type ClienteLocal, type ConfigLocal } from '../lib/local';
import { salvarLembreteLocal } from '../lib/sincronizacao';
import { AbasReceber } from './QuemDeve';

function dataCurta(iso: string): string {
  const [, m, d] = iso.split('-');
  return `${d}/${m}`;
}

/**
 * Cobrar hoje: quem tem parcela vencendo nos próximos 2 dias (lembrete gentil)
 * e quem está em atraso (volta a cada 7 dias desde o último aviso). O botão
 * abre o WhatsApp com a mensagem pronta e registra o envio, mesmo offline.
 */
export function CobrarHoje() {
  const clientes = useLiveQuery(() => db.clientes.toArray(), []);
  const parcelas = useLiveQuery(() => db.parcelas.toArray(), []);
  const lembretes = useLiveQuery(() => db.lembretes.toArray(), []);
  const cfg = useLiveQuery(() => db.config.get(1), []);
  const hoje = hojeISO();

  const itens = useMemo(() => listaCobrar(parcelas ?? [], lembretes ?? [], hoje, cfg), [parcelas, lembretes, hoje, cfg]);
  const cad = cadenciaCobranca(cfg);
  const nomes = useMemo(() => new Map((clientes ?? []).map((c) => [c.id, c])), [clientes]);

  // Enviados hoje (para ver o que já foi feito).
  const enviadosHoje = (lembretes ?? []).filter((l) => new Date(l.enviado_em).toDateString() === new Date().toDateString());

  if (!clientes || !parcelas || !lembretes) return <p className="discreto">Carregando…</p>;

  const atrasos = itens.filter((i) => i.tipo === 'atraso');
  const avisos = itens.filter((i) => i.tipo === 'lembrete');

  return (
    <section className="venda">
      <div className="cabecalho-pagina">
        <h1>Receber</h1>
        <AbasReceber />
      </div>

      {itens.length === 0 && (
        <div className="cartao">
          <p style={{ margin: 0 }}>Ninguém para cobrar hoje</p>
          {enviadosHoje.length > 0 && (
            <p className="discreto pequeno" style={{ margin: '6px 0 0' }}>
              {enviadosHoje.length} mensage{enviadosHoje.length === 1 ? 'm enviada' : 'ns enviadas'} hoje.
            </p>
          )}
        </div>
      )}

      {atrasos.length > 0 && (
        <>
          <h2 className="titulo-secao">Em atraso</h2>
          <ul className="lista-cobrar">
            {atrasos.map((i) => (
              <CartaoCobrar key={i.cliente_id} item={i} cliente={nomes.get(i.cliente_id)} cfg={cfg} hoje={hoje} />
            ))}
          </ul>
        </>
      )}
      {avisos.length > 0 && (
        <>
          <h2 className="titulo-secao">Vence em breve</h2>
          <ul className="lista-cobrar">
            {avisos.map((i) => (
              <CartaoCobrar key={i.cliente_id} item={i} cliente={nomes.get(i.cliente_id)} cfg={cfg} hoje={hoje} />
            ))}
          </ul>
        </>
      )}

      <p className="discreto pequeno" style={{ marginTop: 16 }}>
        Lembrete: parcelas que vencem em até {cad.lembreteDiasAntes} dias. Atraso: volta para a lista {cad.atrasoRepetirDias} dias depois do
        último aviso. Os textos ficam em <Link to="/configuracoes">Ajustes</Link>.
      </p>
    </section>
  );
}

function CartaoCobrar({ item, cliente, cfg, hoje }: { item: ItemCobrar; cliente?: ClienteLocal; cfg?: ConfigLocal; hoje: string }) {
  const [verTexto, setVerTexto] = useState(false);
  const nome = cliente?.nome ?? 'Cliente';
  const telefone = cliente?.telefone ?? null;

  function registrar() {
    void salvarLembreteLocal({
      id: crypto.randomUUID(),
      cliente_id: item.cliente_id,
      tipo: item.tipo,
      parcelas: item.parcelas.map((p) => p.id),
      valor: item.valor,
      enviado_em: new Date().toISOString(),
      situacao: 'pendente',
    });
  }

  const n = item.parcelas.length;
  return (
    <li className={`cartao cartao-cobrar ${item.tipo}`}>
      <div className="cobrar-topo">
        <Link to={`/clientes/${item.cliente_id}`} className="res-texto">
          <strong>{nome}</strong>
          <span className="discreto pequeno">
            {n} parcela{n === 1 ? '' : 's'} ·{' '}
            {item.tipo === 'atraso'
              ? `${item.dias_atraso} dia${item.dias_atraso === 1 ? '' : 's'} de atraso`
              : item.vencimento === hoje
                ? 'vence hoje'
                : `vence ${dataCurta(item.vencimento)}`}
            {item.ultimo_aviso && ` · último aviso ${new Date(item.ultimo_aviso).toLocaleDateString('pt-BR').slice(0, 5)}`}
          </span>
        </Link>
        <strong className="preco">{formatarMoeda(item.valor)}</strong>
      </div>
      {verTexto && <pre className="previa-mensagem">{mensagemCobranca(item, nome, cfg, hoje)}</pre>}
      <div className="acoes-cobrar">
        <button className="botao mini discreto" onClick={() => setVerTexto(!verTexto)}>
          {verTexto ? 'Esconder texto' : 'Ver texto'}
        </button>
        {telefone ? (
          <a
            className="botao whatsapp"
            href={linkCobranca(item, nome, telefone, cfg, hoje)}
            target="_blank"
            rel="noreferrer"
            onClick={registrar}
          >
            WhatsApp
          </a>
        ) : (
          <button className="botao" onClick={registrar} title="Cliente sem telefone: marque depois de avisar por outro meio">
            Sem telefone · marcar avisada
          </button>
        )}
      </div>
    </li>
  );
}
