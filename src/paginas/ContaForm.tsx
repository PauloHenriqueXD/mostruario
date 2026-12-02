import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { CAMPOS_CONTA, listarFornecedores, normalizarConta, parcelarConta, type Conta, type FornecedorResumo } from '../lib/contas';
import { formatarMoeda, hojeISO, lerMoeda, moedaParaCampo } from '../lib/formato';
import { sincronizar } from '../lib/sincronizacao';
import { mensagemErro, supabase } from '../lib/supabase';

/**
 * Lançar conta de fornecedor (à vista ou parcelada) ou editar uma parcela.
 * Precisa de internet.
 */
export function ContaForm() {
  const { id } = useParams();
  const [busca] = useSearchParams();
  const navigate = useNavigate();
  const editando = !!id;
  const [fornecedores, setFornecedores] = useState<FornecedorResumo[]>([]);
  const [conta, setConta] = useState<Conta | null>(null);
  const [descricao, setDescricao] = useState('');
  const [fornecedorId, setFornecedorId] = useState(busca.get('fornecedor') ?? '');
  const [buscaForn, setBuscaForn] = useState('');
  const [valorTxt, setValorTxt] = useState('');
  const [parcelas, setParcelas] = useState(1);
  const [vencimento, setVencimento] = useState(hojeISO());
  const [observacoes, setObservacoes] = useState('');
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    void listarFornecedores().then(setFornecedores).catch((e) => setErro(mensagemErro(e)));
  }, []);

  useEffect(() => {
    if (!id) return;
    void supabase
      .from('contas_pagar')
      .select(CAMPOS_CONTA)
      .eq('id', id)
      .single()
      .then(({ data, error }) => {
        if (error) return setErro(mensagemErro(error));
        const c = normalizarConta(data as unknown as Conta);
        setConta(c);
        setDescricao(c.descricao);
        setFornecedorId(c.fornecedor_id ?? '');
        setValorTxt(moedaParaCampo(c.valor));
        setVencimento(c.vencimento);
        setObservacoes(c.observacoes ?? '');
      });
  }, [id]);

  const valor = lerMoeda(valorTxt);
  const previa = useMemo(
    () => (!editando && valor && valor > 0 && vencimento ? parcelarConta(valor, parcelas, vencimento) : []),
    [editando, valor, parcelas, vencimento],
  );
  const fornecedor = fornecedores.find((f) => f.id === fornecedorId);
  const sugestoes = buscaForn.trim()
    ? fornecedores.filter((f) => f.nome.toLowerCase().includes(buscaForn.trim().toLowerCase())).slice(0, 12)
    : [];

  const problemas: string[] = [];
  if (!descricao.trim()) problemas.push('Escreva a descrição.');
  if (valor === null || Number.isNaN(valor) || valor <= 0) problemas.push('Digite o valor.');
  if (!vencimento) problemas.push('Escolha o vencimento.');
  if (editando && conta && valor && valor < conta.valor_pago) problemas.push(`Já foram pagos ${formatarMoeda(conta.valor_pago)}.`);

  async function salvar() {
    if (problemas.length) return;
    setSalvando(true);
    setErro(null);
    try {
      if (editando && conta) {
        const { error } = await supabase
          .from('contas_pagar')
          .update({
            descricao: descricao.trim(),
            fornecedor_id: fornecedorId || null,
            valor,
            vencimento,
            observacoes: observacoes.trim() || null,
            status: conta.valor_pago >= (valor ?? 0) - 0.004 ? 'paga' : 'aberta',
          })
          .eq('id', conta.id);
        if (error) throw error;
        await supabase.from('ajustes').insert({
          tabela: 'contas_pagar',
          registro_id: conta.id,
          valor_antes: { descricao: conta.descricao, fornecedor_id: conta.fornecedor_id, valor: conta.valor, vencimento: conta.vencimento },
          valor_depois: { descricao: descricao.trim(), fornecedor_id: fornecedorId || null, valor, vencimento },
          motivo: 'Conta a pagar editada',
        });
        void sincronizar();
        navigate(`/contas/${conta.id}`, { replace: true });
      } else {
        const lancamento = crypto.randomUUID();
        const linhas = previa.map((p) => ({
          ...p,
          lancamento_id: lancamento,
          fornecedor_id: fornecedorId || null,
          descricao: descricao.trim(),
          observacoes: observacoes.trim() || null,
        }));
        const { error } = await supabase.from('contas_pagar').insert(linhas);
        if (error) throw error;
        void sincronizar();
        navigate(fornecedorId && busca.get('fornecedor') ? `/fornecedores/${fornecedorId}` : '/contas', { replace: true });
      }
    } catch (e) {
      setErro(`Não foi possível salvar: ${mensagemErro(e)}`);
      setSalvando(false);
    }
  }

  if (!navigator.onLine) return <p className="aviso-offline">Lançar contas precisa de internet.</p>;

  return (
    <section className="venda">
      <Link to={editando ? `/contas/${id}` : '/contas'} className="voltar">
        ← {editando ? 'Conta' : 'Contas a pagar'}
      </Link>
      <div className="cabecalho-pagina" style={{ marginTop: 6 }}>
        <h1>{editando ? 'Editar conta' : 'Nova conta'}</h1>
      </div>

      <div className="bloco formulario-conta">
        <label>
          Descrição
          <input value={descricao} onChange={(e) => setDescricao(e.target.value)} placeholder="Ex.: pedido de brincos" autoFocus={!editando} />
        </label>

        <div className="sub">
          <span className="rotulo">Fornecedor (opcional)</span>
          {fornecedor ? (
            <div className="cliente-escolhida">
              <strong>{fornecedor.nome}</strong>
              <button type="button" className="botao mini" onClick={() => setFornecedorId('')}>
                Trocar
              </button>
            </div>
          ) : (
            <>
              <input type="search" placeholder="Buscar fornecedor" value={buscaForn} onChange={(e) => setBuscaForn(e.target.value)} />
              {sugestoes.length > 0 && (
                <ul className="resultados">
                  {sugestoes.map((f) => (
                    <li key={f.id}>
                      <button
                        type="button"
                        onClick={() => {
                          setFornecedorId(f.id);
                          setBuscaForn('');
                        }}
                      >
                        <span className="res-texto">
                          <strong>{f.nome}</strong>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>

        <label>
          {editando ? 'Valor desta parcela' : 'Valor total'}
          <input className="campo-valor" inputMode="decimal" placeholder="R$ 0,00" value={valorTxt} onChange={(e) => setValorTxt(e.target.value)} />
        </label>

        {!editando && (
          <div className="sub">
            <span className="rotulo">Parcelas</span>
            <div className="opcoes">
              {Array.from({ length: 12 }, (_, k) => k + 1).map((n) => (
                <button key={n} type="button" className={parcelas === n ? 'ativo' : ''} onClick={() => setParcelas(n)}>
                  {n}x
                </button>
              ))}
            </div>
          </div>
        )}

        <label>
          {editando || parcelas === 1 ? 'Vencimento' : '1º vencimento'}
          <input type="date" className="campo-data" value={vencimento} onChange={(e) => setVencimento(e.target.value)} />
        </label>

        {previa.length > 1 && (
          <ul className="lista-parcelas">
            {previa.map((p) => (
              <li key={p.id}>
                <span className="discreto">
                  {p.numero}/{p.total_parcelas}
                </span>
                <span>{p.vencimento.split('-').reverse().join('/')}</span>
                <strong>{formatarMoeda(p.valor)}</strong>
              </li>
            ))}
          </ul>
        )}

        <details className="sub">
          <summary className="rotulo">Observação</summary>
          <textarea rows={2} value={observacoes} onChange={(e) => setObservacoes(e.target.value)} />
        </details>
      </div>

      {erro && <p className="erro">{erro}</p>}
      {descricao && valorTxt && problemas.length > 0 && (
        <ul className="erro lista-problemas">
          {problemas.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}

      <div className="barra-total">
        <div>
          <span className="discreto pequeno">{editando ? 'Parcela' : parcelas > 1 ? `${parcelas} parcelas` : 'À vista'}</span>
          <span className="total">{formatarMoeda(valor && valor > 0 ? valor : 0)}</span>
        </div>
        <button className="botao primario grande" disabled={!!problemas.length || salvando} onClick={() => void salvar()}>
          {salvando ? 'Salvando…' : 'Salvar'}
        </button>
      </div>
    </section>
  );
}
