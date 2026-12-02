import { useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import { linkQueroEsta, separarCondicoes, textoBonito, type PecaCatalogo } from '../lib/catalogo';
import { formatarMoeda } from '../lib/formato';
import { normalizar } from '../lib/local';
import { supabase, urlFoto } from '../lib/supabase';
import { linkWhatsApp } from '../lib/venda';

interface CatalogoServidor {
  titulo: string;
  modo: string;
  mostrar_preco: boolean;
  colecao: string | null;
  loja: { nome: string; whatsapp: string; instagram: string | null; condicoes: string | null };
  pecas: (Omit<PecaCatalogo, 'id'> & { novidade: boolean })[];
}

/**
 * Vitrine pública (sem login), aberta pelo link que a loja manda no WhatsApp.
 * Os dados vêm só da função catalogo_publico(): código, descrição, preço e fotos
 * das peças ativas com estoque. Cada peça tem "Quero esta" com mensagem pronta.
 */
export function CatalogoPublico() {
  const { slug } = useParams();
  const [cat, setCat] = useState<CatalogoServidor | null | undefined>(undefined);
  const [erro, setErro] = useState(false);
  const [busca, setBusca] = useState('');
  const [aberta, setAberta] = useState<CatalogoServidor['pecas'][number] | null>(null);

  useEffect(() => {
    setErro(false);
    setCat(undefined);
    void supabase.rpc('catalogo_publico', { p_slug: slug ?? 'tudo' }).then(({ data, error }) => {
      if (error) setErro(true);
      else setCat((data as CatalogoServidor | null) ?? null);
    });
  }, [slug]);

  useEffect(() => {
    if (cat) document.title = `${cat.titulo} · ${cat.loja.nome}`;
  }, [cat]);

  const lista = useMemo(() => {
    const termo = normalizar(busca.trim());
    if (!cat) return [];
    if (!termo) return cat.pecas;
    return cat.pecas.filter((p) => normalizar(`${p.codigo} ${p.descricao} ${p.categoria ?? ''}`).includes(termo));
  }, [cat, busca]);

  if (erro) return <div className="vitrine-vazia">Não foi possível abrir o catálogo agora. Tente de novo em instantes.</div>;
  if (cat === undefined) return <div className="vitrine-vazia">Carregando…</div>;
  if (cat === null) return <div className="vitrine-vazia">Este catálogo não está mais disponível.</div>;

  const zap = cat.loja.whatsapp;

  return (
    <div className="vitrine">
      <header className="vitrine-topo">
        <p className="vitrine-loja">{cat.loja.nome}</p>
        <h1>{cat.titulo}</h1>
        {cat.colecao && cat.colecao !== cat.titulo && <p className="vitrine-colecao">Coleção {cat.colecao}</p>}
        <ul className="vitrine-condicoes">
          {separarCondicoes(cat.loja.condicoes).map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul>
      </header>

      {cat.pecas.length > 8 && (
        <div className="vitrine-busca">
          <input type="search" placeholder="Buscar peça ou código" value={busca} onChange={(e) => setBusca(e.target.value)} />
        </div>
      )}

      {cat.pecas.length === 0 ? (
        <p className="vitrine-vazia">As peças deste catálogo já foram vendidas. Chame no WhatsApp para ver as novidades!</p>
      ) : (
        <ul className="vitrine-grade">
          {lista.map((p) => {
            const promo = p.preco != null && p.preco_promocional != null && p.preco_promocional < p.preco;
            return (
              <li key={p.codigo} className="vitrine-peca">
                <button className="vitrine-foto" onClick={() => p.foto && setAberta(p)}>
                  {p.foto_mini || p.foto ? (
                    <img src={urlFoto((p.foto_mini ?? p.foto)!)} alt={p.descricao} loading="lazy" />
                  ) : (
                    <span className="vitrine-sem-foto">
                      <small>foto em breve</small>
                    </span>
                  )}
                </button>
                <div className="vitrine-info">
                  <span className="vitrine-codigo">CÓD. {p.codigo}</span>
                  <span className="vitrine-descricao">{textoBonito(p.descricao)}</span>
                  {cat.mostrar_preco && p.preco != null && (
                    <span className="vitrine-preco">
                      {promo && <s>{formatarMoeda(p.preco)}</s>}
                      <strong>{formatarMoeda(promo ? p.preco_promocional : p.preco)}</strong>
                    </span>
                  )}
                  {zap && (
                    <a className="vitrine-quero" href={linkQueroEsta(zap, p)} target="_blank" rel="noreferrer">
                      Quero esta
                    </a>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {busca && lista.length === 0 && <p className="vitrine-vazia">Nenhuma peça encontrada.</p>}

      <footer className="vitrine-rodape">
        {zap && (
          <a className="vitrine-quero grande" href={linkWhatsApp(zap, `Oi! Vi o catálogo da ${cat.loja.nome} e queria tirar uma dúvida.`)} target="_blank" rel="noreferrer">
            Falar no WhatsApp
          </a>
        )}
        {cat.loja.instagram && (
          <a className="vitrine-insta" href={`https://instagram.com/${cat.loja.instagram.replace(/^@/, '')}`} target="_blank" rel="noreferrer">
            {cat.loja.instagram}
          </a>
        )}
        <p className="vitrine-assinatura">{cat.loja.nome}</p>
      </footer>

      {aberta && (
        <div className="vitrine-zoom" onClick={() => setAberta(null)}>
          <img src={urlFoto(aberta.foto ?? aberta.foto_mini!)} alt={aberta.descricao} />
          <p>
            {aberta.codigo} · {textoBonito(aberta.descricao)}
          </p>
        </div>
      )}
    </div>
  );
}
