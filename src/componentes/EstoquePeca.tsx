import { useCallback, useEffect, useState } from 'react';
import { TIPOS_AJUSTE_ESTOQUE, corrigir, type TipoAjusteEstoque } from '../lib/correcoes';
import { formatarMoeda } from '../lib/formato';
import { supabase } from '../lib/supabase';

interface Movimento {
  id: string;
  tipo: string;
  quantidade: number;
  motivo: string | null;
  criado_em: string;
}

const NOMES_MOV: Record<string, string> = {
  importacao: 'Importação',
  entrada: 'Entrada',
  venda: 'Venda',
  ajuste: 'Ajuste',
  devolucao: 'Devolução',
  cancelamento: 'Cancelamento',
};

/** Estoque da peça: ajuste (contagem, perda, quebra) e o histórico de movimentos. */
export function EstoquePeca({
  peca,
  aoAjustar,
}: {
  peca: { id: string; estoque: number; preco: number };
  aoAjustar: () => Promise<void> | void;
}) {
  const [tipo, setTipo] = useState<TipoAjusteEstoque>('contagem');
  const [qtd, setQtd] = useState('');
  const [motivo, setMotivo] = useState('');
  const [erro, setErro] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [movimentos, setMovimentos] = useState<Movimento[] | null>(null);

  const carregar = useCallback(async () => {
    const { data } = await supabase
      .from('movimentos_estoque')
      .select('id, tipo, quantidade, motivo, criado_em')
      .eq('peca_id', peca.id)
      .order('criado_em', { ascending: false })
      .limit(40);
    setMovimentos((data as Movimento[]) ?? []);
  }, [peca.id]);

  useEffect(() => {
    void carregar();
  }, [carregar, peca.estoque]);

  async function ajustar() {
    setErro(null);
    setStatus(null);
    const n = Number(qtd);
    if (qtd === '' || !Number.isInteger(n)) return setErro('Informe um número inteiro.');
    if (tipo === 'contagem' && n < 0) return setErro('A quantidade contada não pode ser negativa.');
    if ((tipo === 'perda' || tipo === 'quebra') && n <= 0) return setErro('Quantas peças saíram?');
    if (tipo === 'outro' && !motivo.trim()) return setErro('Informe o motivo.');
    const item: { peca_id: string; contado?: number; quantidade?: number } =
      tipo === 'contagem' ? { peca_id: peca.id, contado: n } : { peca_id: peca.id, quantidade: tipo === 'outro' ? n : -n };
    setOcupado(true);
    try {
      const r = await corrigir<{ ajustadas: number }>('ajustar_estoque', {
        p: { id: crypto.randomUUID(), tipo, motivo: motivo.trim(), itens: [item] },
      });
      setStatus(r.ajustadas ? 'Estoque ajustado.' : 'O estoque já estava com essa quantidade.');
      setQtd('');
      setMotivo('');
      await aoAjustar();
      await carregar();
    } catch (e) {
      const msg = (e as Error).message;
      if (/migração/.test(msg)) await ajusteAntigo(item.quantidade ?? (item.contado ?? 0) - peca.estoque);
      else setErro(msg);
    } finally {
      setOcupado(false);
    }
  }

  /** Sem a migração mais recente: grava o movimento direto, como antes. */
  async function ajusteAntigo(diferenca: number) {
    if (!diferenca) return setStatus('O estoque já estava com essa quantidade.');
    const texto = [TIPOS_AJUSTE_ESTOQUE.find((t) => t.valor === tipo)?.rotulo, motivo.trim()].filter(Boolean).join(' · ');
    const mov = await supabase.from('movimentos_estoque').insert({ peca_id: peca.id, tipo: 'ajuste', quantidade: diferenca, motivo: texto });
    if (mov.error) return setErro(mov.error.message);
    await supabase.from('ajustes').insert({
      tabela: 'pecas',
      registro_id: peca.id,
      valor_antes: { estoque: peca.estoque },
      valor_depois: { estoque: peca.estoque + diferenca },
      motivo: `Estoque · ${texto}`,
    });
    setStatus('Estoque ajustado.');
    setQtd('');
    setMotivo('');
    await aoAjustar();
    await carregar();
  }

  const rotuloQtd =
    tipo === 'contagem' ? 'Quantidade contada' : tipo === 'outro' ? 'Diferença (ex.: 2 ou -1)' : 'Quantas saíram';

  return (
    <div className="cartao">
      <h2>Estoque</h2>
      <p className="estoque-atual">
        <strong>{peca.estoque}</strong> unidade{peca.estoque === 1 ? '' : 's'}
        {peca.preco > 0 && <span className="discreto"> · {formatarMoeda(peca.preco * Math.max(peca.estoque, 0))} em estoque</span>}
      </p>
      <div className="ajuste">
        <div className="opcoes">
          {TIPOS_AJUSTE_ESTOQUE.map((t) => (
            <button key={t.valor} type="button" className={tipo === t.valor ? 'ativo' : ''} onClick={() => setTipo(t.valor)}>
              {t.rotulo}
            </button>
          ))}
        </div>
        <input type="number" inputMode="numeric" step={1} placeholder={rotuloQtd} value={qtd} onChange={(e) => setQtd(e.target.value)} />
        <input
          placeholder={tipo === 'outro' ? 'Motivo (obrigatório)' : 'Observação (opcional)'}
          value={motivo}
          onChange={(e) => setMotivo(e.target.value)}
        />
        <button type="button" className="botao" disabled={ocupado} onClick={() => void ajustar()}>
          {ocupado ? 'Ajustando…' : 'Ajustar'}
        </button>
        {erro && <p className="erro pequeno">{erro}</p>}
        {status && <p className="status pequeno">{status}</p>}
      </div>
      {movimentos && movimentos.length > 0 && (
        <details className="sub">
          <summary>Histórico do estoque</summary>
          <ul className="lista-receber">
            {movimentos.map((m) => (
              <li key={m.id}>
                <span className="res-texto">
                  <span>{NOMES_MOV[m.tipo] ?? m.tipo}{m.motivo ? ` · ${m.motivo}` : ''}</span>
                  <span className="discreto pequeno">{new Date(m.criado_em).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}</span>
                </span>
                <strong className={m.quantidade < 0 ? 'erro-texto' : ''}>
                  {m.quantidade > 0 ? '+' : ''}
                  {m.quantidade}
                </strong>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
