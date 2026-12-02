import { useLiveQuery } from 'dexie-react-hooks';
import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useConfirmacao } from '../componentes/Confirmacao';
import { formatarMoeda, hojeISO, lerMoeda } from '../lib/formato';
import { db, type SaldoAnteriorLocal } from '../lib/local';
import { salvarSaldoLocal } from '../lib/sincronizacao';
import { arred, calcularParcelas } from '../lib/venda';

export function dataCurta(iso: string): string {
  const [a, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}/${a}`;
}

/** Data local (AAAA-MM-DD) de um ISO com hora. */
export function diaLocal(iso: string): string {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * Saldo anterior: confere com a cliente quanto ela deve hoje do saldo
 * importado. Vira parcelas normais, que entram no Receber.
 * Pode ser feito uma vez por cliente (funciona offline).
 */
export function DefinirSaldo() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [confirmar, dialogo] = useConfirmacao();
  const cliente = useLiveQuery(() => db.clientes.get(id!), [id]);
  const importado = useLiveQuery(() => db.importados.get(id!).then((l) => l ?? null), [id]);

  const [valorTxt, setValorTxt] = useState('');
  const [qtd, setQtd] = useState(1);
  const [venc, setVenc] = useState(hojeISO());
  const [observacoes, setObservacoes] = useState('');
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  const valor = lerMoeda(valorTxt) ?? 0;
  const valido = Number.isFinite(valor) && valor > 0;
  const parcelas = useMemo(
    () => (valido ? calcularParcelas(valor, 0, qtd, venc, hojeISO(), 'dinheiro') : []),
    [valido, valor, qtd, venc],
  );

  if (cliente === undefined || importado === undefined) return <p className="discreto">Carregando…</p>;
  if (!cliente) return <p className="erro">Cliente não encontrada neste aparelho.</p>;

  if (importado?.conferido_em) {
    return (
      <section className="venda">
        <Link to={`/clientes/${cliente.id}`} className="voltar">
          ← {cliente.nome}
        </Link>
        <p className="status" style={{ marginTop: 16 }}>
          Saldo já conferido em {dataCurta(diaLocal(importado.conferido_em))}. Para corrigir, use “Refazer” na página da cliente
          (com internet).
        </p>
      </section>
    );
  }

  async function salvar(naoDeve: boolean, receberDepois: boolean) {
    if (!cliente) return;
    setErro(null);
    if (!naoDeve && !valido) {
      setErro('Digite quanto ela deve hoje.');
      return;
    }
    const pergunta = naoDeve
      ? `Confirmar que ${cliente.nome} não deve nada? Isso só pode ser feito uma vez.`
      : `Lançar saldo de ${formatarMoeda(valor)} para ${cliente.nome}${qtd > 1 ? ` em ${qtd}x` : ''}? Isso só pode ser feito uma vez.`;
    if (!(await confirmar(pergunta, { confirmar: naoDeve ? 'Não deve nada' : 'Lançar saldo' }))) return;

    setSalvando(true);
    const sid = crypto.randomUUID();
    const saldo: SaldoAnteriorLocal = {
      id: sid,
      cliente_id: cliente.id,
      cliente_nome: cliente.nome,
      data: new Date().toISOString(),
      valor_total: naoDeve ? 0 : arred(valor),
      observacoes: observacoes.trim(),
      parcelas: naoDeve
        ? []
        : parcelas.map((p) => ({ id: p.id, numero: p.numero, total_parcelas: p.total_parcelas, vencimento: p.vencimento, valor: p.valor })),
      situacao: 'pendente',
      avisos: [],
      erro: null,
    };
    try {
      await salvarSaldoLocal(saldo);
      navigate(receberDepois ? `/clientes/${cliente.id}/receber` : `/clientes/${cliente.id}`, { replace: true });
    } catch (e) {
      setErro(`Não foi possível salvar: ${(e as Error).message}`);
      setSalvando(false);
    }
  }

  return (
    <section className="venda">
      {dialogo}
      <Link to={`/clientes/${cliente.id}`} className="voltar">
        ← {cliente.nome}
      </Link>
      <div className="cabecalho-pagina" style={{ marginTop: 6 }}>
        <h1>Saldo atual</h1>
      </div>

      {importado && importado.aberto > 0.004 && (
        <p className="aviso-offline pequeno" style={{ marginTop: 0, marginBottom: 12 }}>
          A importação marca {formatarMoeda(importado.aberto)} em aberto ({importado.parcelas_abertas} parcela
          {importado.parcelas_abertas > 1 ? 's' : ''}). Confira com a cliente antes de lançar.
        </p>
      )}

      <div className="bloco">
        <h2>Quanto ela deve hoje?</h2>
        <input
          className="campo-valor"
          inputMode="decimal"
          placeholder="R$ 0,00"
          value={valorTxt}
          onChange={(e) => setValorTxt(e.target.value)}
          autoFocus
          style={{ width: '100%' }}
        />

        <div className="sub">
          <span className="rotulo">Parcelas</span>
          <div className="opcoes">
            {Array.from({ length: 12 }, (_, k) => k + 1).map((n) => (
              <button key={n} type="button" className={qtd === n ? 'ativo' : ''} onClick={() => setQtd(n)}>
                {n}x
              </button>
            ))}
          </div>
        </div>
        <div className="sub">
          <label className="rotulo" htmlFor="venc-saldo">
            {qtd > 1 ? '1º vencimento' : 'Vencimento'}
          </label>
          <input id="venc-saldo" type="date" className="campo-data" value={venc} onChange={(e) => e.target.value && setVenc(e.target.value)} />
        </div>
        {parcelas.length > 1 && (
          <ul className="lista-parcelas">
            {parcelas.map((p) => (
              <li key={p.id}>
                <span className="discreto">
                  {p.numero}/{p.total_parcelas}
                </span>
                <span>{dataCurta(p.vencimento)}</span>
                <strong>{formatarMoeda(p.valor)}</strong>
              </li>
            ))}
          </ul>
        )}

        <details className="sub">
          <summary className="rotulo">Observação</summary>
          <textarea rows={2} value={observacoes} onChange={(e) => setObservacoes(e.target.value)} placeholder="Ex.: conferido com a cliente pelo caderno" />
        </details>
      </div>

      {erro && <p className="erro">{erro}</p>}

      <div className="acoes-venda">
        <button className="botao primario grande" disabled={salvando || !valido} onClick={() => void salvar(false, true)}>
          Lançar saldo e receber agora
        </button>
        <button className="botao" disabled={salvando || !valido} onClick={() => void salvar(false, false)}>
          Só lançar o saldo
        </button>
        <button className="botao" disabled={salvando} onClick={() => void salvar(true, false)}>
          Não deve nada
        </button>
      </div>
    </section>
  );
}
