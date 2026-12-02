import { useLiveQuery } from 'dexie-react-hooks';
import { useMemo } from 'react';
import { somarDias } from '../lib/cobranca';
import { formatarMoeda, hojeISO } from '../lib/formato';
import { db, type RecebivelLocal } from '../lib/local';
import { conferirRecebiveis } from '../lib/sincronizacao';
import { arred } from '../lib/venda';

const DIAS_SEMANA = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];

function rotuloDia(iso: string, hoje: string): string {
  const [a, m, d] = iso.split('-').map(Number);
  const curto = `${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}`;
  if (iso === hoje) return `Hoje · ${curto}`;
  if (iso === somarDias(hoje, 1)) return `Amanhã · ${curto}`;
  if (iso === somarDias(hoje, -1)) return `Ontem · ${curto}`;
  return `${DIAS_SEMANA[new Date(a, m - 1, d).getDay()]} · ${curto}`;
}

function nomeForma(r: RecebivelLocal): string {
  if (r.forma === 'cartao_debito') return 'débito';
  const n = r.parcelas_cartao ?? 1;
  return `${r.forma === 'link' ? 'link' : 'crédito'}${n > 1 ? ` ${n}x` : ''}`;
}

/**
 * A receber do cartão: o líquido de cada venda no cartão, pela data prevista
 * (o prazo de cada meio de cobrança fica em Ajustes). "Conferido" marca o que
 * já caiu na conta. Funciona offline.
 */
export function Cartao() {
  const recebiveis = useLiveQuery(() => db.recebiveis.toArray(), []);
  const hoje = hojeISO();
  const amanha = somarDias(hoje, 1);

  const { grupos, conferidos } = useMemo(() => {
    const abertos = (recebiveis ?? []).filter((r) => !r.conferido_em);
    const mapa = new Map<string, RecebivelLocal[]>();
    for (const r of abertos) mapa.set(r.data_prevista, [...(mapa.get(r.data_prevista) ?? []), r]);
    return {
      grupos: [...mapa.entries()].sort((a, b) => a[0].localeCompare(b[0])),
      conferidos: (recebiveis ?? [])
        .filter((r) => r.conferido_em)
        .sort((a, b) => b.data_prevista.localeCompare(a.data_prevista) || b.data_venda.localeCompare(a.data_venda))
        .slice(0, 40),
    };
  }, [recebiveis]);

  if (!recebiveis) return <p className="discreto">Carregando…</p>;

  const soma = (lista: RecebivelLocal[]) => arred(lista.reduce((s, r) => s + r.liquido, 0));
  const deAmanha = soma(grupos.find(([d]) => d === amanha)?.[1] ?? []);
  const atrasados = grupos.filter(([d]) => d < hoje).flatMap(([, l]) => l);
  const deHoje = soma(grupos.find(([d]) => d === hoje)?.[1] ?? []);
  const total = soma(grupos.flatMap(([, l]) => l));

  return (
    <section className="venda">
      <div className="cabecalho-pagina">
        <h1>A receber do cartão</h1>
      </div>

      <div className="cartao resumo-receber">
        <p className="rotulo">Entra amanhã</p>
        <p className="valor-destaque">{formatarMoeda(deAmanha)}</p>
        <p className="discreto pequeno">
          {deHoje > 0 && `Hoje ${formatarMoeda(deHoje)} · `}
          Total a conferir {formatarMoeda(total)}
          {atrasados.length > 0 && (
            <>
              {' · '}
              <span className="erro-texto">
                {atrasados.length} já devia{atrasados.length > 1 ? 'm' : ''} ter caído
              </span>
            </>
          )}
        </p>
      </div>

      {grupos.length === 0 && <p className="discreto">Nada a conferir. As vendas no cartão aparecem aqui.</p>}

      {grupos.map(([dia, lista]) => (
        <div key={dia} className={`bloco grupo-cartao${dia < hoje ? ' atrasado' : ''}`}>
          <div className="cabecalho-grupo">
            <h2>{rotuloDia(dia, hoje)}</h2>
            <strong>{formatarMoeda(soma(lista))}</strong>
          </div>
          <ul className="lista-receber">
            {lista
              .sort((a, b) => a.adquirente.localeCompare(b.adquirente) || a.data_venda.localeCompare(b.data_venda))
              .map((r) => (
                <LinhaRecebivel key={r.id} r={r} />
              ))}
          </ul>
          <button className="botao" onClick={() => void conferirRecebiveis(lista.map((r) => r.id), true)}>
            Conferido · tudo de {rotuloDia(dia, hoje).split(' · ')[0].toLowerCase()}
          </button>
        </div>
      ))}

      {conferidos.length > 0 && (
        <details className="bloco">
          <summary>Conferidos recentes</summary>
          <ul className="lista-receber">
            {conferidos.map((r) => (
              <LinhaRecebivel key={r.id} r={r} conferido />
            ))}
          </ul>
        </details>
      )}

      <p className="discreto pequeno">
        A data prevista segue o prazo de recebimento de cada meio (dias corridos). O valor é o líquido, já sem a taxa.
      </p>
    </section>
  );
}

function LinhaRecebivel({ r, conferido = false }: { r: RecebivelLocal; conferido?: boolean }) {
  const venda = r.venda_numero ? `nº ${r.venda_numero}` : r.venda_codigo ? r.venda_codigo : '';
  return (
    <li className={conferido ? 'intocada' : ''}>
      <span className="res-texto">
        <span>
          {r.adquirente} · {nomeForma(r)}
        </span>
        <span className="discreto pequeno">
          {[r.cliente_nome, venda && `venda ${venda}`].filter(Boolean).join(' · ')} · bruto {formatarMoeda(r.bruto)} − taxa{' '}
          {formatarMoeda(r.taxa_valor)}
          {conferido && ` · previsto ${r.data_prevista.split('-').reverse().slice(0, 2).join('/')}`}
        </span>
      </span>
      <span className="res-lado">
        <strong>{formatarMoeda(r.liquido)}</strong>
        {conferido ? (
          <button className="botao mini discreto" onClick={() => void conferirRecebiveis([r.id], false)}>
            Desmarcar
          </button>
        ) : (
          <button className="botao mini" onClick={() => void conferirRecebiveis([r.id], true)}>
            Conferido
          </button>
        )}
      </span>
    </li>
  );
}
