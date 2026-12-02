import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useMemo, useState } from 'react';
import { useEstadoSinc } from '../componentes/StatusSinc';
import {
  TITULOS,
  carregarPecasCatalogo,
  criarLinkCatalogo,
  gerarCatalogoPDF,
  type FiltroCatalogo,
  type LayoutCatalogo,
  type ModoCatalogo,
} from '../lib/catalogo';
import { formatarMoeda } from '../lib/formato';
import { db, normalizar, precoVenda } from '../lib/local';
import { compartilharArquivo } from '../lib/pdf';
import { mensagemErro, supabase, urlFoto } from '../lib/supabase';

const CHAVE_RASCUNHO = 'mostruario:catalogo';

interface Rascunho {
  modo: ModoCatalogo;
  colecaoId: string | null;
  selecionadas: string[];
  layout: LayoutCatalogo;
  mostrarPreco: boolean;
  titulo: string;
}

function lerRascunho(): Rascunho {
  const padrao: Rascunho = { modo: 'novidades', colecaoId: null, selecionadas: [], layout: 'grade', mostrarPreco: true, titulo: '' };
  try {
    return { ...padrao, ...(JSON.parse(localStorage.getItem(CHAVE_RASCUNHO) ?? '{}') as Partial<Rascunho>) };
  } catch {
    return padrao;
  }
}

const MODOS: { valor: ModoCatalogo; rotulo: string }[] = [
  { valor: 'estoque', rotulo: 'Tudo em estoque' },
  { valor: 'novidades', rotulo: 'Novidades' },
  { valor: 'selecao', rotulo: 'Escolher peças' },
];

/** Catálogo em PDF e link online, montado no celular. */
export function Catalogo() {
  const [r, setR] = useState<Rascunho>(lerRascunho);
  const mudar = (parcial: Partial<Rascunho>) => setR((atual) => ({ ...atual, ...parcial }));
  useEffect(() => localStorage.setItem(CHAVE_RASCUNHO, JSON.stringify(r)), [r]);

  const sinc = useEstadoSinc();
  const [colecoes, setColecoes] = useState<{ id: string; nome: string }[]>([]);
  const [busca, setBusca] = useState('');
  const [progresso, setProgresso] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);

  const pecas = useLiveQuery(() => db.pecas.filter((p) => p.estoque > 0).toArray(), []);
  const cfg = useLiveQuery(() => db.config.get(1), []);

  useEffect(() => {
    if (!sinc.online) return;
    void supabase
      .from('colecoes')
      .select('id, nome')
      .eq('ativo', true)
      .order('nome')
      .then(({ data }) => setColecoes(data ?? []));
  }, [sinc.online]);

  // Ao mudar a escolha, o link antigo deixa de valer para ela.
  useEffect(() => setLink(null), [r.modo, r.colecaoId, r.selecionadas, r.mostrarPreco, r.titulo]);

  const contagem = useMemo(() => {
    const lista = pecas ?? [];
    return {
      estoque: lista.length,
      novidades: lista.filter((p) => p.novidade).length,
      selecao: r.selecionadas.filter((id) => lista.some((p) => p.id === id)).length,
    };
  }, [pecas, r.selecionadas]);

  const resultados = useMemo(() => {
    const termo = normalizar(busca.trim());
    if (!termo || !pecas) return [];
    return pecas.filter((p) => p.busca.includes(termo)).slice(0, 40);
  }, [busca, pecas]);
  const escolhidas = useMemo(() => {
    const mapa = new Map((pecas ?? []).map((p) => [p.id, p]));
    return r.selecionadas.map((id) => mapa.get(id)).filter((p) => !!p);
  }, [pecas, r.selecionadas]);

  const filtro: FiltroCatalogo = { modo: r.modo, colecaoId: r.colecaoId, selecionadas: r.selecionadas };
  const colecao = colecoes.find((c) => c.id === r.colecaoId)?.nome ?? null;
  const titulo = r.titulo.trim() || colecao || TITULOS[r.modo];
  const vazio = contagem[r.modo] === 0 && !r.colecaoId;

  function alternar(id: string) {
    mudar({ selecionadas: r.selecionadas.includes(id) ? r.selecionadas.filter((x) => x !== id) : [...r.selecionadas, id] });
  }

  async function gerarPDF() {
    setErro(null);
    setOcupado(true);
    setProgresso('Buscando as peças…');
    try {
      const lista = await carregarPecasCatalogo(filtro);
      if (!lista.length) {
        setErro('Nenhuma peça ativa com estoque nesse filtro.');
        return;
      }
      const blob = await gerarCatalogoPDF(
        lista,
        {
          titulo,
          layout: r.layout,
          mostrarPreco: r.mostrarPreco,
          colecao,
          onProgresso: (f, t) => setProgresso(`Preparando fotos ${f} de ${t}…`),
        },
        cfg,
      );
      setProgresso('Pronto');
      await compartilharArquivo(blob, `Catálogo - ${titulo}.pdf`);
    } catch (e) {
      setErro(`Não foi possível gerar o PDF: ${mensagemErro(e)}`);
    } finally {
      setOcupado(false);
      setProgresso(null);
    }
  }

  async function enviarLink() {
    setErro(null);
    setOcupado(true);
    try {
      const url = link ?? (await criarLinkCatalogo(filtro, r.mostrarPreco, r.titulo));
      setLink(url);
      const loja = cfg?.nome_loja || 'Minha Loja';
      const texto = `${titulo} da ${loja}. Veja as peças e me chame no WhatsApp: ${url}`;
      if (navigator.share) {
        try {
          await navigator.share({ title: `${loja} · ${titulo}`, text: texto });
          return;
        } catch (e) {
          if ((e as Error).name === 'AbortError') return;
        }
      }
      window.open(`https://wa.me/?text=${encodeURIComponent(texto)}`, '_blank');
    } catch (e) {
      setErro(`Não foi possível criar o link: ${mensagemErro(e)}`);
    } finally {
      setOcupado(false);
    }
  }

  return (
    <section className="venda">
      <div className="cabecalho-pagina">
        <h1>Catálogo</h1>
      </div>

      <div className="bloco">
        <h2>O que mostrar</h2>
        <div className="opcoes opcoes-3">
          {MODOS.map((m) => (
            <button key={m.valor} className={r.modo === m.valor ? 'ativo' : ''} onClick={() => mudar({ modo: m.valor })}>
              {m.rotulo}
              <span className="contagem">{contagem[m.valor]}</span>
            </button>
          ))}
        </div>
        {r.modo === 'novidades' && contagem.novidades === 0 && (
          <p className="aviso-offline pequeno">Nenhuma peça com estoque está marcada como novidade. Marque em Peças → peça → “Mostrar no catálogo de novidades”.</p>
        )}

        {colecoes.length > 0 && r.modo !== 'selecao' && (
          <div className="sub">
            <label className="rotulo" htmlFor="colecao">
              Coleção (opcional)
            </label>
            <select id="colecao" value={r.colecaoId ?? ''} onChange={(e) => mudar({ colecaoId: e.target.value || null })}>
              <option value="">Todas</option>
              {colecoes.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.nome}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {r.modo === 'selecao' && (
        <div className="bloco">
          <h2>Peças escolhidas ({escolhidas.length})</h2>
          <input type="search" placeholder="Buscar por código ou descrição" value={busca} onChange={(e) => setBusca(e.target.value)} autoComplete="off" />
          {resultados.length > 0 && (
            <ul className="resultados">
              {resultados.map((p) => {
                const ligada = r.selecionadas.includes(p.id);
                return (
                  <li key={p.id}>
                    <button onClick={() => alternar(p.id)} className={ligada ? 'escolhida' : ''}>
                      <span className="mini-foto">{p.foto_mini && <img src={urlFoto(p.foto_mini)} alt="" loading="lazy" />}</span>
                      <span className="res-texto">
                        <strong>{p.codigo}</strong>
                        <span>{p.descricao}</span>
                      </span>
                      <span className="res-lado">
                        <span className="preco">{formatarMoeda(precoVenda(p))}</span>
                        <span className={`marca-escolha${ligada ? ' ligada' : ''}`}>{ligada ? '✓' : '+'}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {escolhidas.length > 0 && (
            <ul className="carrinho">
              {escolhidas.map((p) => (
                <li key={p.id}>
                  <span className="mini-foto">{p.foto_mini && <img src={urlFoto(p.foto_mini)} alt="" loading="lazy" />}</span>
                  <span className="res-texto">
                    <strong>{p.codigo}</strong>
                    <span>{p.descricao}</span>
                  </span>
                  <button className="botao mini discreto" onClick={() => alternar(p.id)}>
                    Tirar
                  </button>
                </li>
              ))}
            </ul>
          )}
          {escolhidas.length > 0 && (
            <button className="botao mini discreto" style={{ marginTop: 8 }} onClick={() => mudar({ selecionadas: [] })}>
              Limpar seleção
            </button>
          )}
        </div>
      )}

      <div className="bloco">
        <h2>Como fica</h2>
        <div className="sub" style={{ marginTop: 0 }}>
          <span className="rotulo">Layout do PDF</span>
          <div className="opcoes">
            <button className={r.layout === 'grade' ? 'ativo' : ''} onClick={() => mudar({ layout: 'grade' })}>
              6 por página
            </button>
            <button className={r.layout === 'destaque' ? 'ativo' : ''} onClick={() => mudar({ layout: 'destaque' })}>
              1 por página
            </button>
          </div>
        </div>
        <div className="sub">
          <span className="rotulo">Preço</span>
          <div className="opcoes">
            <button className={r.mostrarPreco ? 'ativo' : ''} onClick={() => mudar({ mostrarPreco: true })}>
              Mostrar
            </button>
            <button className={!r.mostrarPreco ? 'ativo' : ''} onClick={() => mudar({ mostrarPreco: false })}>
              Esconder
            </button>
          </div>
        </div>
        <details className="sub">
          <summary>Título (opcional)</summary>
          <input value={r.titulo} onChange={(e) => mudar({ titulo: e.target.value })} placeholder={colecao ?? TITULOS[r.modo]} maxLength={40} />
        </details>
      </div>

      {link && (
        <p className="status pequeno link-catalogo">
          Link: <a href={link} target="_blank" rel="noreferrer">{link}</a>
        </p>
      )}
      {progresso && <p className="discreto">{progresso}</p>}
      {erro && <p className="erro">{erro}</p>}

      <div className="acoes-venda">
        <button className="botao primario grande" disabled={ocupado || vazio} onClick={() => void gerarPDF()}>
          {ocupado && progresso ? 'Gerando…' : 'Gerar PDF'}
        </button>
        <button className="botao whatsapp grande" disabled={ocupado || vazio || !sinc.online} onClick={() => void enviarLink()}>
          Enviar link
        </button>
        {link && (
          <button
            className="botao"
            onClick={() => {
              void navigator.clipboard?.writeText(link);
            }}
          >
            Copiar link
          </button>
        )}
      </div>
      {!sinc.online && <p className="aviso-offline pequeno">Sem internet: o PDF sai com as peças do aparelho e fotos já guardadas; o link precisa de internet.</p>}
    </section>
  );
}
