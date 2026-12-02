import { useLiveQuery } from 'dexie-react-hooks';
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { formatarMoeda, hojeISO } from '../lib/formato';
import { db, normalizar, saldoParcela } from '../lib/local';

interface Resumo {
  aberto: number;
  vencido: number;
  proximo: string | null;
}

/** Clientes do aparelho. Sem busca, mostra quem tem saldo em aberto (vencidas primeiro). */
export function Clientes() {
  const [busca, setBusca] = useState('');
  const [verImportados, setVerImportados] = useState(false);
  const clientes = useLiveQuery(() => db.clientes.toArray(), []);
  const parcelas = useLiveQuery(() => db.parcelas.toArray(), []);
  const importado = useLiveQuery(() => db.importados.toArray(), []);

  // Saldo importado ainda não conferido (só referência, não é cobrado).
  const aConferir = useMemo(
    () => new Map((importado ?? []).filter((l) => !l.conferido_em && l.aberto > 0.004).map((l) => [l.cliente_id, l.aberto])),
    [importado],
  );

  const resumo = useMemo(() => {
    const hoje = hojeISO();
    const m = new Map<string, Resumo>();
    for (const p of parcelas ?? []) {
      if (p.status !== 'aberta') continue;
      const s = saldoParcela(p);
      if (s <= 0.004) continue;
      const r = m.get(p.cliente_id) ?? { aberto: 0, vencido: 0, proximo: null };
      r.aberto += s;
      if (p.vencimento < hoje) r.vencido += s;
      if (!r.proximo || p.vencimento < r.proximo) r.proximo = p.vencimento;
      m.set(p.cliente_id, r);
    }
    return m;
  }, [parcelas]);

  const lista = useMemo(() => {
    if (!clientes) return [];
    const termo = normalizar(busca.trim());
    if (termo) {
      const digitos = busca.replace(/\D/g, '');
      return clientes
        .filter((c) => c.busca.includes(termo) || (digitos.length >= 4 && (c.telefone ?? '').includes(digitos)))
        .sort((a, b) => a.nome.localeCompare(b.nome))
        .slice(0, 60);
    }
    if (verImportados)
      return clientes.filter((c) => aConferir.has(c.id)).sort((a, b) => a.nome.localeCompare(b.nome));
    return clientes
      .filter((c) => resumo.has(c.id))
      .sort((a, b) => (resumo.get(a.id)!.proximo ?? '').localeCompare(resumo.get(b.id)!.proximo ?? ''));
  }, [clientes, busca, resumo, verImportados, aConferir]);

  const totalAberto = [...resumo.values()].reduce((s, r) => s + r.aberto, 0);

  return (
    <section className="venda">
      <div className="cabecalho-pagina">
        <h1>Clientes</h1>
      </div>
      <div className="bloco">
        <input
          type="search"
          placeholder="Buscar por nome, apelido ou telefone"
          value={busca}
          onChange={(e) => setBusca(e.target.value)}
          autoComplete="off"
        />
        {!busca && (
          <p className="discreto pequeno" style={{ margin: '10px 0 0' }}>
            {resumo.size
              ? `${resumo.size} cliente${resumo.size > 1 ? 's' : ''} com saldo em aberto · ${formatarMoeda(totalAberto)}`
              : 'Nenhuma cliente com parcela em aberto. Busque pelo nome para abrir o cadastro.'}
          </p>
        )}
        {!busca && aConferir.size > 0 && (
          <div className="segmentos filtro-clientes">
            <button className={verImportados ? '' : 'ativo'} onClick={() => setVerImportados(false)}>
              Com saldo
            </button>
            <button className={verImportados ? 'ativo' : ''} onClick={() => setVerImportados(true)}>
              Saldo importado a conferir ({aConferir.size})
            </button>
          </div>
        )}
      </div>

      {lista.length > 0 && (
        <ul className="lista-vendas">
          {lista.map((c) => {
            const r = resumo.get(c.id);
            return (
              <li key={c.id}>
                <Link to={`/clientes/${c.id}`}>
                  <span className="res-texto">
                    <strong>{c.nome}</strong>
                    <span className="discreto">{[c.apelido, c.telefone].filter(Boolean).join(' · ') || '—'}</span>
                    {r?.proximo && (
                      <span className="discreto pequeno">Próximo vencimento {r.proximo.split('-').reverse().join('/')}</span>
                    )}
                  </span>
                  {!r && aConferir.has(c.id) && (
                    <span className="res-lado">
                      <span className="selo-situacao pendente">a conferir {formatarMoeda(aConferir.get(c.id))}</span>
                    </span>
                  )}
                  {r && (
                    <span className="res-lado">
                      <span className="preco">{formatarMoeda(r.aberto)}</span>
                      {r.vencido > 0.004 && <span className="selo-situacao erro-selo">vencido {formatarMoeda(r.vencido)}</span>}
                    </span>
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      {busca && clientes && lista.length === 0 && <p className="discreto">Nenhuma cliente encontrada.</p>}
    </section>
  );
}
