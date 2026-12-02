import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useConfirmacao } from '../componentes/Confirmacao';
import { EstoquePeca } from '../componentes/EstoquePeca';
import { hojeISO, lerMoeda, moedaParaCampo } from '../lib/formato';
import { comprimirFoto } from '../lib/imagens';
import { BUCKET_FOTOS, mensagemErro, supabase, urlFoto } from '../lib/supabase';
import type { Categoria, Colecao, FotoPeca, Fornecedor, Peca } from '../lib/tipos';

interface Campos {
  codigo: string;
  descricao: string;
  categoria_id: string;
  fornecedor_id: string;
  custo: string;
  preco: string;
  preco_promocional: string;
  novidade: boolean;
  data_entrada: string;
  observacoes: string;
}

const VAZIO: Campos = {
  codigo: '',
  descricao: '',
  categoria_id: '',
  fornecedor_id: '',
  custo: '',
  preco: '',
  preco_promocional: '',
  novidade: true,
  data_entrada: hojeISO(),
  observacoes: '',
};

interface Pendente {
  arquivo: File;
  previa: string;
}

function camposDaPeca(p: Peca): Campos {
  return {
    codigo: p.codigo,
    descricao: p.descricao,
    categoria_id: p.categoria_id ?? '',
    fornecedor_id: p.fornecedor_id ?? '',
    custo: moedaParaCampo(p.custo),
    preco: moedaParaCampo(p.preco),
    preco_promocional: moedaParaCampo(p.preco_promocional),
    novidade: p.novidade,
    data_entrada: p.data_entrada,
    observacoes: p.observacoes ?? '',
  };
}

/** Comprime e envia uma foto; devolve a linha criada em fotos_peca. */
async function enviarFoto(pecaId: string, arquivo: File, principal: boolean, ordem: number): Promise<FotoPeca> {
  const { grande, mini } = await comprimirFoto(arquivo);
  const nome = crypto.randomUUID();
  const caminho = `${pecaId}/${nome}.jpg`;
  const caminhoMini = `${pecaId}/${nome}-mini.jpg`;
  const bucket = supabase.storage.from(BUCKET_FOTOS);
  const up1 = await bucket.upload(caminho, grande, { contentType: 'image/jpeg', cacheControl: '31536000' });
  if (up1.error) throw up1.error;
  const up2 = await bucket.upload(caminhoMini, mini, { contentType: 'image/jpeg', cacheControl: '31536000' });
  if (up2.error) throw up2.error;
  const { data, error } = await supabase
    .from('fotos_peca')
    .insert({ peca_id: pecaId, caminho, caminho_mini: caminhoMini, principal, ordem })
    .select()
    .single();
  if (error) throw error;
  return data as FotoPeca;
}

export function PecaForm() {
  const { id } = useParams();
  const nova = !id;
  const navegar = useNavigate();
  const [confirmar, dialogo] = useConfirmacao();

  const [campos, setCampos] = useState<Campos>(VAZIO);
  const [peca, setPeca] = useState<Peca | null>(null);
  const [categorias, setCategorias] = useState<Categoria[]>([]);
  const [fornecedores, setFornecedores] = useState<Fornecedor[]>([]);
  const [colecoes, setColecoes] = useState<Colecao[]>([]);
  const [colecoesSel, setColecoesSel] = useState<Set<string>>(new Set());
  const [novaColecao, setNovaColecao] = useState('');
  const [fotos, setFotos] = useState<FotoPeca[]>([]);
  const [pendentes, setPendentes] = useState<Pendente[]>([]);
  const [quantidadeInicial, setQuantidadeInicial] = useState('1');

  const [carregando, setCarregando] = useState(!nova);
  const [salvando, setSalvando] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);

  const definir = <K extends keyof Campos>(k: K, v: Campos[K]) => setCampos((c) => ({ ...c, [k]: v }));

  useEffect(() => {
    supabase.from('categorias').select('id, nome, ordem, ativo').order('ordem').then(({ data }) => setCategorias(data ?? []));
    supabase.from('fornecedores').select('id, nome, ativo').order('nome').then(({ data }) => setFornecedores(data ?? []));
    supabase.from('colecoes').select('id, nome, ativo').order('nome').then(({ data }) => setColecoes(data ?? []));
  }, []);

  async function carregarPeca(pecaId: string) {
    const [p, f, c] = await Promise.all([
      supabase.from('pecas').select('*').eq('id', pecaId).single(),
      supabase.from('fotos_peca').select('*').eq('peca_id', pecaId).order('ordem'),
      supabase.from('peca_colecao').select('colecao_id').eq('peca_id', pecaId),
    ]);
    if (p.error) {
      setErro(mensagemErro(p.error));
      return;
    }
    const dados = p.data as Peca;
    setPeca(dados);
    setCampos(camposDaPeca(dados));
    setFotos((f.data ?? []) as FotoPeca[]);
    setColecoesSel(new Set((c.data ?? []).map((x) => x.colecao_id as string)));
  }

  useEffect(() => {
    if (!id) return;
    setCarregando(true);
    carregarPeca(id).finally(() => setCarregando(false));
  }, [id]);

  const margem = useMemo(() => {
    const custo = lerMoeda(campos.custo);
    const preco = lerMoeda(campos.preco);
    if (!custo || !preco || Number.isNaN(custo) || Number.isNaN(preco)) return null;
    return Math.round(((preco - custo) / preco) * 100);
  }, [campos.custo, campos.preco]);

  async function salvar(e: FormEvent) {
    e.preventDefault();
    setErro(null);

    const custo = lerMoeda(campos.custo);
    const preco = lerMoeda(campos.preco);
    const promo = lerMoeda(campos.preco_promocional);
    if ([custo, preco, promo].some((v) => v !== null && Number.isNaN(v))) {
      setErro('Confira os valores: use números, por exemplo 89,90.');
      return;
    }
    const qtdInicial = nova ? Number(quantidadeInicial || 0) : 0;
    if (!Number.isInteger(qtdInicial) || qtdInicial < 0) {
      setErro('A quantidade inicial deve ser um número inteiro.');
      return;
    }

    const registro = {
      codigo: campos.codigo.trim(),
      descricao: campos.descricao.trim(),
      categoria_id: campos.categoria_id || null,
      fornecedor_id: campos.fornecedor_id || null,
      custo: custo ?? 0,
      preco: preco ?? 0,
      preco_promocional: promo,
      novidade: campos.novidade,
      data_entrada: campos.data_entrada || hojeISO(),
      observacoes: campos.observacoes.trim() || null,
    };

    setSalvando(true);
    try {
      let pecaId = id;
      if (nova) {
        setStatus('Salvando a peça…');
        const { data, error } = await supabase.from('pecas').insert(registro).select('id').single();
        if (error) throw error;
        pecaId = data.id as string;
        if (qtdInicial > 0) {
          const mov = await supabase
            .from('movimentos_estoque')
            .insert({ peca_id: pecaId, tipo: 'entrada', quantidade: qtdInicial, motivo: 'Cadastro da peça' });
          if (mov.error) throw mov.error;
        }
      } else if (peca) {
        setStatus('Salvando alterações…');
        const { error } = await supabase.from('pecas').update(registro).eq('id', peca.id);
        if (error) throw error;
        const antes: Record<string, unknown> = {};
        const depois: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(registro)) {
          const anterior = (peca as unknown as Record<string, unknown>)[k];
          if (String(anterior ?? '') !== String(v ?? '')) {
            antes[k] = anterior;
            depois[k] = v;
          }
        }
        if (Object.keys(depois).length) {
          await supabase.from('ajustes').insert({
            tabela: 'pecas',
            registro_id: peca.id,
            valor_antes: antes,
            valor_depois: depois,
            motivo: 'Edição do cadastro',
          });
        }
      }

      // Coleções
      await supabase.from('peca_colecao').delete().eq('peca_id', pecaId!);
      if (colecoesSel.size) {
        const { error } = await supabase
          .from('peca_colecao')
          .insert([...colecoesSel].map((colecao_id) => ({ peca_id: pecaId, colecao_id })));
        if (error) throw error;
      }

      // Fotos escolhidas antes de a peça existir
      for (let i = 0; i < pendentes.length; i++) {
        setStatus(`Enviando foto ${i + 1} de ${pendentes.length}…`);
        await enviarFoto(pecaId!, pendentes[i].arquivo, i === 0, i);
      }
      pendentes.forEach((p) => URL.revokeObjectURL(p.previa));
      setPendentes([]);
      setStatus(null);

      if (nova) navegar(`/pecas/${pecaId}`, { replace: true });
      else await carregarPeca(pecaId!);
      setStatus('Salvo.');
    } catch (err) {
      setStatus(null);
      setErro(mensagemErro(err));
    } finally {
      setSalvando(false);
    }
  }

  async function adicionarFotos(arquivos: FileList | null) {
    if (!arquivos?.length) return;
    const lista = Array.from(arquivos);
    if (nova) {
      setPendentes((p) => [...p, ...lista.map((arquivo) => ({ arquivo, previa: URL.createObjectURL(arquivo) }))]);
      return;
    }
    setErro(null);
    try {
      let atuais = fotos;
      for (let i = 0; i < lista.length; i++) {
        setStatus(`Enviando foto ${i + 1} de ${lista.length}…`);
        const ordem = atuais.reduce((m, f) => Math.max(m, f.ordem + 1), 0);
        const criada = await enviarFoto(id!, lista[i], atuais.length === 0, ordem);
        atuais = [...atuais, criada];
        setFotos(atuais);
      }
      setStatus('Fotos enviadas.');
    } catch (err) {
      setStatus(null);
      setErro(mensagemErro(err));
    }
  }

  async function tornarPrincipal(foto: FotoPeca) {
    await supabase.from('fotos_peca').update({ principal: false }).eq('peca_id', foto.peca_id).eq('principal', true);
    const { error } = await supabase.from('fotos_peca').update({ principal: true }).eq('id', foto.id);
    if (error) setErro(mensagemErro(error));
    setFotos((fs) => fs.map((f) => ({ ...f, principal: f.id === foto.id })));
  }

  async function removerFoto(foto: FotoPeca) {
    if (!(await confirmar('Remover esta foto?', { confirmar: 'Remover', perigo: true }))) return;
    const { error } = await supabase.from('fotos_peca').delete().eq('id', foto.id);
    if (error) {
      setErro(mensagemErro(error));
      return;
    }
    await supabase.storage.from(BUCKET_FOTOS).remove([foto.caminho, foto.caminho_mini]);
    const restantes = fotos.filter((f) => f.id !== foto.id);
    setFotos(restantes);
    if (foto.principal && restantes[0]) await tornarPrincipal(restantes[0]);
  }

  async function alternarAtivo() {
    if (!peca) return;
    const ativar = !peca.ativo;
    const pergunta = ativar
      ? 'Reativar esta peça?'
      : 'Inativar esta peça? Ela some das listas e dos catálogos, mas o histórico é mantido.';
    if (!(await confirmar(pergunta, { confirmar: ativar ? 'Reativar' : 'Inativar', perigo: !ativar }))) return;
    const { error } = await supabase.from('pecas').update({ ativo: ativar }).eq('id', peca.id);
    if (error) {
      setErro(mensagemErro(error));
      return;
    }
    await supabase.from('ajustes').insert({
      tabela: 'pecas',
      registro_id: peca.id,
      valor_antes: { ativo: peca.ativo },
      valor_depois: { ativo: ativar },
      motivo: ativar ? 'Peça reativada' : 'Peça inativada',
    });
    await carregarPeca(peca.id);
    setStatus(ativar ? 'Peça reativada.' : 'Peça inativada.');
  }

  async function criarColecao() {
    const nome = novaColecao.trim();
    if (!nome) return;
    const { data, error } = await supabase.from('colecoes').insert({ nome }).select('id, nome, ativo').single();
    if (error) {
      setErro(mensagemErro(error));
      return;
    }
    setColecoes((cs) => [...cs, data as Colecao].sort((a, b) => a.nome.localeCompare(b.nome)));
    setColecoesSel((s) => new Set(s).add((data as Colecao).id));
    setNovaColecao('');
  }

  if (carregando) return <p className="discreto">Carregando…</p>;

  const categoriasVisiveis = categorias.filter((c) => c.ativo || c.id === campos.categoria_id);
  const fornecedoresVisiveis = fornecedores.filter((f) => f.ativo || f.id === campos.fornecedor_id);

  return (
    <section className="form-peca">
      {dialogo}
      <div className="cabecalho-pagina">
        <div>
          <Link to="/pecas" className="voltar">
            ← Peças
          </Link>
          <h1>{nova ? 'Nova peça' : campos.codigo}</h1>
          {peca && !peca.ativo && <span className="selo-inativa">Inativa</span>}
        </div>
      </div>

      {erro && <p className="erro">{erro}</p>}
      {status && <p className="status">{status}</p>}

      <form onSubmit={salvar} className="colunas">
        <div className="cartao">
          <h2>Dados da peça</h2>
          <div className="grade-campos">
            <label>
              Código
              <input value={campos.codigo} onChange={(e) => definir('codigo', e.target.value)} required />
            </label>
            <label>
              Categoria
              <select value={campos.categoria_id} onChange={(e) => definir('categoria_id', e.target.value)}>
                <option value="">—</option>
                {categoriasVisiveis.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.nome}
                  </option>
                ))}
              </select>
            </label>
            <label className="largo">
              Descrição
              <input value={campos.descricao} onChange={(e) => definir('descricao', e.target.value)} required />
            </label>
            <label>
              Custo (R$)
              <input inputMode="decimal" value={campos.custo} onChange={(e) => definir('custo', e.target.value)} />
            </label>
            <label>
              Preço de venda (R$)
              <input inputMode="decimal" value={campos.preco} onChange={(e) => definir('preco', e.target.value)} />
              {margem !== null && <small className="discreto">Margem: {margem}%</small>}
            </label>
            <label>
              Preço promocional (R$)
              <input
                inputMode="decimal"
                placeholder="opcional"
                value={campos.preco_promocional}
                onChange={(e) => definir('preco_promocional', e.target.value)}
              />
            </label>
            <label>
              Fornecedor
              <select value={campos.fornecedor_id} onChange={(e) => definir('fornecedor_id', e.target.value)}>
                <option value="">—</option>
                {fornecedoresVisiveis.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.nome}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Data de entrada
              <input type="date" value={campos.data_entrada} onChange={(e) => definir('data_entrada', e.target.value)} />
            </label>
            {nova && (
              <label>
                Quantidade inicial
                <input
                  type="number"
                  min={0}
                  step={1}
                  value={quantidadeInicial}
                  onChange={(e) => setQuantidadeInicial(e.target.value)}
                />
              </label>
            )}
            <label className="marcar">
              <input type="checkbox" checked={campos.novidade} onChange={(e) => definir('novidade', e.target.checked)} />
              Mostrar no catálogo de novidades
            </label>
            <label className="largo">
              Observações
              <textarea rows={2} value={campos.observacoes} onChange={(e) => definir('observacoes', e.target.value)} />
            </label>
          </div>

          <h3>Coleções (opcional)</h3>
          <div className="chips">
            {colecoes
              .filter((c) => c.ativo || colecoesSel.has(c.id))
              .map((c) => (
                <label key={c.id} className={`chip${colecoesSel.has(c.id) ? ' ligado' : ''}`}>
                  <input
                    type="checkbox"
                    checked={colecoesSel.has(c.id)}
                    onChange={(e) =>
                      setColecoesSel((s) => {
                        const n = new Set(s);
                        if (e.target.checked) n.add(c.id);
                        else n.delete(c.id);
                        return n;
                      })
                    }
                  />
                  {c.nome}
                </label>
              ))}
            <span className="nova-colecao">
              <input
                placeholder="Nova coleção"
                value={novaColecao}
                onChange={(e) => setNovaColecao(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    criarColecao();
                  }
                }}
              />
              <button type="button" className="botao discreto" onClick={criarColecao}>
                Criar
              </button>
            </span>
          </div>

          <div className="acoes">
            <button className="botao primario" disabled={salvando}>
              {salvando ? 'Salvando…' : nova ? 'Cadastrar peça' : 'Salvar alterações'}
            </button>
          </div>
        </div>

        <div className="lateral">
          <div className="cartao">
            <h2>Fotos</h2>
            <ul className="grade-fotos">
              {fotos.map((f) => (
                <li key={f.id} className={f.principal ? 'principal' : ''}>
                  <img src={urlFoto(f.caminho_mini)} alt="" />
                  <div className="foto-acoes">
                    {f.principal ? (
                      <span className="selo">Principal</span>
                    ) : (
                      <button type="button" className="botao mini" onClick={() => tornarPrincipal(f)}>
                        Principal
                      </button>
                    )}
                    <button type="button" className="botao mini perigo" onClick={() => removerFoto(f)}>
                      Remover
                    </button>
                  </div>
                </li>
              ))}
              {pendentes.map((p, i) => (
                <li key={p.previa} className={i === 0 ? 'principal' : ''}>
                  <img src={p.previa} alt="" />
                  <div className="foto-acoes">
                    <span className="discreto">envia ao salvar</span>
                    <button
                      type="button"
                      className="botao mini perigo"
                      onClick={() => {
                        URL.revokeObjectURL(p.previa);
                        setPendentes((ps) => ps.filter((x) => x !== p));
                      }}
                    >
                      Tirar
                    </button>
                  </div>
                </li>
              ))}
            </ul>
            <label className="botao enviar-fotos">
              + Adicionar fotos
              <input
                type="file"
                accept="image/*"
                multiple
                hidden
                onChange={(e) => {
                  adicionarFotos(e.target.files);
                  e.target.value = '';
                }}
              />
            </label>
          </div>

          {peca && <EstoquePeca peca={peca} aoAjustar={() => carregarPeca(peca.id)} />}

          {peca && (
            <div className="cartao">
              <h2>Situação</h2>
              <p className="discreto">
                {peca.ativo
                  ? 'Peça ativa: aparece nas listas e pode entrar nos catálogos.'
                  : 'Peça inativa: não aparece nas listas nem nos catálogos.'}
              </p>
              <button type="button" className={`botao${peca.ativo ? ' perigo' : ''}`} onClick={alternarAtivo}>
                {peca.ativo ? 'Inativar peça' : 'Reativar peça'}
              </button>
            </div>
          )}
        </div>
      </form>
    </section>
  );
}
