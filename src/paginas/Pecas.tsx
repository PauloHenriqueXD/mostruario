import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useEstadoSinc } from '../componentes/StatusSinc';
import { formatarMoeda } from '../lib/formato';
import { db, normalizar, type PecaLocal } from '../lib/local';
import { erroDeRede } from '../lib/sincronizacao';
import { mensagemErro, supabase, urlFoto } from '../lib/supabase';
import type { Categoria, PecaLista } from '../lib/tipos';

const POR_PAGINA = 60;

type Situacao = 'estoque' | 'todas' | 'inativas';

const SITUACOES: { valor: Situacao; rotulo: string }[] = [
  { valor: 'estoque', rotulo: 'Com estoque' },
  { valor: 'todas', rotulo: 'Todas as ativas' },
  { valor: 'inativas', rotulo: 'Inativas' },
];

/** Remove caracteres que quebram o filtro `or` do PostgREST. */
function limparBusca(t: string): string {
  return t.replace(/[,()*%\\"]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Peça guardada no aparelho no formato da listagem. */
function daLocal(p: PecaLocal): PecaLista {
  return {
    id: p.id,
    codigo: p.codigo,
    descricao: p.descricao,
    preco: p.preco,
    preco_promocional: p.preco_promocional,
    estoque: p.estoque,
    novidade: p.novidade ?? false,
    ativo: true,
    categoria: p.categoria ? { nome: p.categoria } : null,
    fotos_peca: p.foto_mini ? [{ caminho_mini: p.foto_mini, principal: true, ordem: 0 }] : [],
  };
}

function miniatura(p: PecaLista): string | null {
  const fotos = [...p.fotos_peca].sort((a, b) => Number(b.principal) - Number(a.principal) || a.ordem - b.ordem);
  return fotos[0] ? urlFoto(fotos[0].caminho_mini) : null;
}

export function Pecas() {
  const [params, setParams] = useSearchParams();
  const busca = params.get('busca') ?? '';
  const categoria = params.get('categoria') ?? '';
  const situacao = (params.get('situacao') as Situacao) ?? 'estoque';

  const [textoBusca, setTextoBusca] = useState(busca);
  const [categorias, setCategorias] = useState<Categoria[]>([]);
  const [pecas, setPecas] = useState<PecaLista[]>([]);
  const [total, setTotal] = useState(0);
  const [pagina, setPagina] = useState(0);
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState<string | null>(null);

  // Sem internet: consulta pelas peças guardadas no aparelho (só leitura).
  const sinc = useEstadoSinc();
  const [falhaRede, setFalhaRede] = useState(false);
  useEffect(() => {
    if (sinc.online) setFalhaRede(false);
  }, [sinc.online]);
  const modoLocal = !sinc.online || falhaRede;
  const locais = useLiveQuery<PecaLocal[] | null>(() => (modoLocal ? db.pecas.toArray() : Promise.resolve(null)), [modoLocal]);

  function mudar(chave: string, valor: string) {
    const novo = new URLSearchParams(params);
    if (valor) novo.set(chave, valor);
    else novo.delete(chave);
    setParams(novo, { replace: true });
  }

  useEffect(() => {
    supabase
      .from('categorias')
      .select('id, nome, ordem, ativo')
      .eq('ativo', true)
      .order('ordem')
      .then(({ data }) => data && setCategorias(data));
  }, [modoLocal]);

  // Busca com atraso curto enquanto digita
  useEffect(() => {
    const t = setTimeout(() => {
      if (textoBusca !== busca) mudar('busca', textoBusca);
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [textoBusca]);

  useEffect(() => setPagina(0), [busca, categoria, situacao]);

  useEffect(() => {
    if (modoLocal) return;
    let ativo = true;
    setCarregando(true);
    setErro(null);

    let q = supabase
      .from('pecas')
      .select(
        'id, codigo, descricao, preco, preco_promocional, estoque, novidade, ativo, categoria:categorias(nome), fotos_peca(caminho_mini, principal, ordem)',
        { count: 'exact' },
      )
      .order('data_entrada', { ascending: false })
      .order('codigo')
      .range(pagina * POR_PAGINA, pagina * POR_PAGINA + POR_PAGINA - 1);

    if (situacao === 'inativas') q = q.eq('ativo', false);
    else q = q.eq('ativo', true);
    if (situacao === 'estoque') q = q.gt('estoque', 0);
    if (categoria) q = q.eq('categoria_id', categoria);
    const termo = limparBusca(busca);
    if (termo) q = q.or(`codigo.ilike."*${termo}*",descricao.ilike."*${termo}*"`);

    q.then(({ data, count, error }) => {
      if (!ativo) return;
      setCarregando(false);
      if (error) {
        if (erroDeRede(error)) setFalhaRede(true);
        else setErro(mensagemErro(error));
        return;
      }
      const linhas = (data ?? []) as unknown as PecaLista[];
      setPecas((anteriores) => (pagina === 0 ? linhas : [...anteriores, ...linhas]));
      setTotal(count ?? 0);
    });
    return () => {
      ativo = false;
    };
  }, [busca, categoria, situacao, pagina, modoLocal]);

  const filtradasLocais = useMemo(() => {
    if (!locais) return [];
    if (situacao === 'inativas') return []; // o aparelho só guarda as peças ativas
    const partes = normalizar(busca.trim()).split(/\s+/).filter(Boolean);
    return locais
      .filter((p) => situacao !== 'estoque' || p.estoque > 0)
      .filter((p) => !categoria || p.categoria_id === categoria)
      .filter((p) => partes.every((t) => p.busca.includes(t)))
      .sort((a, b) => (b.data_entrada ?? '').localeCompare(a.data_entrada ?? '') || a.codigo.localeCompare(b.codigo));
  }, [locais, busca, categoria, situacao]);

  // Sem internet, as categorias vêm das próprias peças guardadas.
  const categoriasExibidas = useMemo(() => {
    if (categorias.length || !locais) return categorias;
    const mapa = new Map<string, string>();
    for (const p of locais) if (p.categoria_id && p.categoria) mapa.set(p.categoria_id, p.categoria);
    return [...mapa].map(([id, nome]) => ({ id, nome, ordem: 0, ativo: true })).sort((a, b) => a.nome.localeCompare(b.nome));
  }, [categorias, locais]);

  const lista = modoLocal ? filtradasLocais.slice(0, (pagina + 1) * POR_PAGINA).map(daLocal) : pecas;
  const totalExibido = modoLocal ? filtradasLocais.length : total;
  const carregandoExibido = modoLocal ? locais === undefined : carregando;

  return (
    <section>
      <div className="cabecalho-pagina">
        <h1>Peças</h1>
        {!modoLocal && (
          <Link to="/pecas/nova" className="botao primario">
            + Nova peça
          </Link>
        )}
      </div>

      <div className="filtros">
        <input
          type="search"
          placeholder="Buscar por código ou descrição"
          value={textoBusca}
          onChange={(e) => setTextoBusca(e.target.value)}
        />
        <select value={categoria} onChange={(e) => mudar('categoria', e.target.value)}>
          <option value="">Todas as categorias</option>
          {categoriasExibidas.map((c) => (
            <option key={c.id} value={c.id}>
              {c.nome}
            </option>
          ))}
        </select>
        <div className="segmentos" role="group" aria-label="Situação">
          {SITUACOES.map((s) => (
            <button
              key={s.valor}
              className={situacao === s.valor ? 'ativo' : ''}
              onClick={() => mudar('situacao', s.valor === 'estoque' ? '' : s.valor)}
            >
              {s.rotulo}
            </button>
          ))}
        </div>
      </div>

      {modoLocal && (
        <p className="aviso-offline">
          Sem internet: mostrando as peças guardadas neste aparelho. Para cadastrar ou editar, conecte-se.
        </p>
      )}
      {modoLocal && situacao === 'inativas' && <p className="discreto">As peças inativas só aparecem com internet.</p>}
      {erro && !modoLocal && <p className="erro">{erro}</p>}
      <p className="discreto contagem">
        {carregandoExibido && pagina === 0 ? 'Carregando…' : `${totalExibido} peça${totalExibido === 1 ? '' : 's'}`}
      </p>

      <ul className="grade-pecas">
        {lista.map((p) => {
          const foto = miniatura(p);
          const conteudo = (
            <>
                <div className="cartao-peca-foto">
                  {foto ? <img src={foto} alt="" loading="lazy" /> : <span>sem foto</span>}
                  {p.novidade && <span className="selo">Novidade</span>}
                </div>
                <div className="cartao-peca-info">
                  <span className="codigo">{p.codigo}</span>
                  <span className="descricao">{p.descricao}</span>
                  <span className="linha">
                    <span className="preco">
                      {p.preco_promocional != null ? (
                        <>
                          <s>{formatarMoeda(p.preco)}</s> {formatarMoeda(p.preco_promocional)}
                        </>
                      ) : (
                        formatarMoeda(p.preco)
                      )}
                    </span>
                    <span className={`estoque${p.estoque <= 0 ? ' zerado' : ''}`}>{p.estoque} un.</span>
                  </span>
                  {p.categoria && <span className="discreto">{p.categoria.nome}</span>}
                </div>
            </>
          );
          return (
            <li key={p.id}>
              {modoLocal ? (
                <div className="cartao-peca">{conteudo}</div>
              ) : (
                <Link to={`/pecas/${p.id}`} className={`cartao-peca${p.ativo ? '' : ' inativa'}`}>
                  {conteudo}
                </Link>
              )}
            </li>
          );
        })}
      </ul>

      {lista.length < totalExibido && (
        <div className="centro">
          <button className="botao" disabled={carregandoExibido} onClick={() => setPagina((n) => n + 1)}>
            {carregando ? 'Carregando…' : 'Carregar mais'}
          </button>
        </div>
      )}
    </section>
  );
}
