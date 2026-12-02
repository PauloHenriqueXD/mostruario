import { useLiveQuery } from 'dexie-react-hooks';
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useConfirmacao } from '../componentes/Confirmacao';
import { useEstadoSinc } from '../componentes/StatusSinc';
import { TIPOS_AJUSTE_ESTOQUE, corrigir, type TipoAjusteEstoque } from '../lib/correcoes';
import { db, normalizar, type PecaLocal } from '../lib/local';

interface Linha {
  peca: PecaLocal;
  qtd: string;
}

/** Ajuste de estoque de várias peças de uma vez (contagem, perda, quebra). */
export function EstoqueLote() {
  const sinc = useEstadoSinc();
  const [confirmar, dialogo] = useConfirmacao();
  const [tipo, setTipo] = useState<TipoAjusteEstoque>('contagem');
  const [busca, setBusca] = useState('');
  const [linhas, setLinhas] = useState<Linha[]>([]);
  const [motivo, setMotivo] = useState('');
  const [erro, setErro] = useState<string | null>(null);
  const [feito, setFeito] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  // Um id por lote: se a internet cair no meio e ela tocar de novo, nada é lançado duas vezes.
  const [loteId, setLoteId] = useState(() => crypto.randomUUID());

  const termo = normalizar(busca.trim());
  const achadas = useLiveQuery(async () => {
    if (termo.length < 2) return [];
    const ids = new Set(linhas.map((l) => l.peca.id));
    const exata = await db.pecas.where('codigo').equalsIgnoreCase(busca.trim()).toArray();
    const outras = await db.pecas
      .filter((p) => p.busca.includes(termo))
      .limit(15)
      .toArray();
    const vistas = new Set<string>();
    return [...exata, ...outras].filter((p) => !ids.has(p.id) && !vistas.has(p.id) && vistas.add(p.id)).slice(0, 12);
  }, [termo, linhas]);

  function incluir(p: PecaLocal) {
    setLinhas((l) => [...l, { peca: p, qtd: '' }]);
    setBusca('');
    setFeito(null);
  }

  const diferencas = useMemo(
    () =>
      linhas.map((l) => {
        if (l.qtd === '' || !Number.isInteger(Number(l.qtd))) return null;
        const n = Number(l.qtd);
        if (tipo === 'contagem') return n - l.peca.estoque;
        if (tipo === 'outro') return n;
        return -n;
      }),
    [linhas, tipo],
  );

  async function enviar() {
    setErro(null);
    if (!linhas.length) return setErro('Inclua pelo menos uma peça.');
    if (diferencas.some((d) => d === null)) return setErro('Preencha a quantidade de todas as peças (número inteiro).');
    if (tipo === 'outro' && !motivo.trim()) return setErro('Informe o motivo.');
    if ((tipo === 'perda' || tipo === 'quebra') && linhas.some((l) => Number(l.qtd) <= 0))
      return setErro('Em perda e quebra, informe quantas peças saíram (maior que zero).');
    if (tipo === 'contagem' && linhas.some((l) => Number(l.qtd) < 0)) return setErro('A contagem não pode ser negativa.');
    const mudam = diferencas.filter((d) => d !== 0).length;
    if (!mudam) return setErro('Nenhuma peça muda de quantidade.');
    if (!(await confirmar(`Ajustar o estoque de ${mudam} peça${mudam > 1 ? 's' : ''}?`, { confirmar: 'Ajustar' }))) return;
    setOcupado(true);
    try {
      const itens = linhas.map((l) =>
        tipo === 'contagem'
          ? { peca_id: l.peca.id, contado: Number(l.qtd) }
          : { peca_id: l.peca.id, quantidade: tipo === 'outro' ? Number(l.qtd) : -Number(l.qtd) },
      );
      const r = await corrigir<{ ajustadas: number }>('ajustar_estoque', { p: { id: loteId, tipo, motivo: motivo.trim(), itens } });
      setFeito(`${r.ajustadas} peça${r.ajustadas === 1 ? '' : 's'} ajustada${r.ajustadas === 1 ? '' : 's'}.`);
      setLinhas([]);
      setMotivo('');
      setLoteId(crypto.randomUUID());
    } catch (e) {
      setErro((e as Error).message);
    } finally {
      setOcupado(false);
    }
  }

  const rotuloQtd = tipo === 'contagem' ? 'Contei' : tipo === 'outro' ? '+/−' : 'Saíram';

  return (
    <section>
      {dialogo}
      <div className="cabecalho-pagina">
        <h1>Ajustar estoque</h1>
        <Link to="/correcoes" className="botao discreto">
          Correções
        </Link>
      </div>
      {!sinc.online && <p className="aviso-offline">Sem internet: monte a lista e envie quando a conexão voltar.</p>}

      <div className="cartao">
        <span className="rotulo">Tipo de ajuste</span>
        <div className="opcoes">
          {TIPOS_AJUSTE_ESTOQUE.map((t) => (
            <button key={t.valor} type="button" className={tipo === t.valor ? 'ativo' : ''} onClick={() => setTipo(t.valor)}>
              {t.rotulo}
            </button>
          ))}
        </div>
        <p className="discreto pequeno">
          {tipo === 'contagem' && 'Digite quantas unidades você contou de cada peça. O sistema acerta a diferença.'}
          {(tipo === 'perda' || tipo === 'quebra') && 'Digite quantas unidades saíram de cada peça.'}
          {tipo === 'outro' && 'Digite a diferença: positivo entra, negativo sai.'}
        </p>

        <input
          type="search"
          placeholder="Código ou nome da peça"
          value={busca}
          onChange={(e) => setBusca(e.target.value)}
          autoComplete="off"
        />
        {achadas && achadas.length > 0 && (
          <ul className="lista-receber sugestoes-lote">
            {achadas.map((p) => (
              <li key={p.id}>
                <button type="button" className="linha-botao" onClick={() => incluir(p)}>
                  <span className="res-texto">
                    <strong>{p.codigo}</strong>
                    <span>{p.descricao}</span>
                  </span>
                  <span className="discreto pequeno">{p.estoque} un.</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {linhas.length > 0 && (
        <div className="cartao">
          <ul className="lista-receber lista-lote">
            {linhas.map((l, i) => {
              const d = diferencas[i];
              return (
                <li key={l.peca.id}>
                  <span className="res-texto">
                    <strong>{l.peca.codigo}</strong>
                    <span>{l.peca.descricao}</span>
                    <span className="discreto pequeno">
                      Sistema: {l.peca.estoque}
                      {d !== null && d !== 0 && (
                        <>
                          {' → '}
                          {l.peca.estoque + d} ({d > 0 ? '+' : ''}
                          {d})
                        </>
                      )}
                    </span>
                  </span>
                  <input
                    className="qtd-lote"
                    type="number"
                    inputMode="numeric"
                    step={1}
                    aria-label={`${rotuloQtd} ${l.peca.codigo}`}
                    placeholder={rotuloQtd}
                    value={l.qtd}
                    onChange={(e) => setLinhas((ls) => ls.map((x, j) => (j === i ? { ...x, qtd: e.target.value } : x)))}
                  />
                  <button
                    type="button"
                    className="botao mini discreto"
                    aria-label={`Tirar ${l.peca.codigo}`}
                    onClick={() => setLinhas((ls) => ls.filter((_, j) => j !== i))}
                  >
                    ✕
                  </button>
                </li>
              );
            })}
          </ul>
          <input
            placeholder={tipo === 'outro' ? 'Motivo (obrigatório)' : 'Observação (opcional)'}
            value={motivo}
            onChange={(e) => setMotivo(e.target.value)}
          />
          <div className="acoes">
            <button className="botao primario" disabled={ocupado || !sinc.online} onClick={() => void enviar()}>
              {ocupado ? 'Ajustando…' : `Ajustar ${linhas.length} peça${linhas.length > 1 ? 's' : ''}`}
            </button>
          </div>
        </div>
      )}
      {erro && <p className="erro">{erro}</p>}
      {feito && <p className="status">{feito}</p>}
    </section>
  );
}
