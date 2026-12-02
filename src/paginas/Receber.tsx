import { useLiveQuery } from 'dexie-react-hooks';
import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { BlocoImportado } from '../componentes/BlocoImportado';
import { encargosSobre, fatorEncargos } from '../lib/cobranca';
import { formatarMoeda, hojeISO, lerMoeda, moedaParaCampo } from '../lib/formato';
import { codigoCurto, db, type FormaRecebimento, type PagamentoLocal } from '../lib/local';
import {
  FORMAS_RECEBIMENTO,
  descreverLinha,
  dinheiroLinha,
  distribuir,
  distribuirManual,
  encargosEmAberto,
  parcelasParaReceber,
  rotuloParcela,
  totalAberto,
  totalQuitar,
} from '../lib/recebimento';
import { salvarPagamentoLocal } from '../lib/sincronizacao';
import { arred } from '../lib/venda';

/**
 * Receber da cliente: começa pelo dinheiro. Ela digita quanto recebeu e a
 * forma; o sistema abate das parcelas mais antigas e mostra a prévia.
 */
export function Receber() {
  const { id } = useParams();
  const navigate = useNavigate();
  const cliente = useLiveQuery(() => db.clientes.get(id!), [id]);
  const parcelas = useLiveQuery(() => db.parcelas.where('cliente_id').equals(id!).toArray(), [id]);

  const [valorTxt, setValorTxt] = useState('');
  const [forma, setForma] = useState<FormaRecebimento>('pix');
  const [quitar, setQuitar] = useState(false);
  const [descontoTxt, setDescontoTxt] = useState('');
  const [ajustar, setAjustar] = useState(false);
  const [manual, setManual] = useState<Record<string, string>>({});
  const [observacoes, setObservacoes] = useState('');
  const [salvando, setSalvando] = useState(false);
  const [erroSalvar, setErroSalvar] = useState<string | null>(null);
  const [dispensar, setDispensar] = useState(false);
  const hoje = hojeISO();

  const abertas = useMemo(() => parcelasParaReceber(parcelas ?? []), [parcelas]);
  const saldo = useMemo(() => totalAberto(parcelas ?? []), [parcelas]);
  const encargos = useMemo(() => encargosEmAberto(abertas, hoje), [abertas, hoje]);
  const op = useMemo(() => ({ hoje, dispensar }), [hoje, dispensar]);

  const desconto = quitar ? (lerMoeda(descontoTxt) ?? 0) : 0;
  const descontoOk = Number.isFinite(desconto) ? Math.max(desconto, 0) : 0;
  const maximo = totalQuitar(abertas, descontoOk, op);
  const valor = quitar ? maximo : (lerMoeda(valorTxt) ?? 0);

  const auto = useMemo(
    () => distribuir(abertas, Number.isFinite(valor) ? Math.max(valor, 0) : 0, descontoOk, op),
    [abertas, valor, descontoOk, op],
  );
  const linhas = ajustar
    ? distribuirManual(
        abertas,
        Object.fromEntries(abertas.map((p) => [p.id, lerMoeda(manual[p.id] ?? '') ?? 0])),
        descontoOk,
        op,
      )
    : auto;
  const principalPago = arred(linhas.reduce((s, l) => s + (Number.isFinite(l.valor) ? l.valor : 0), 0));
  const multaTotal = arred(linhas.reduce((s, l) => s + l.multa, 0));
  const jurosTotal = arred(linhas.reduce((s, l) => s + l.juros, 0));

  // Problemas que impedem confirmar
  const problemas: string[] = [];
  if (!Number.isFinite(valor) || (quitar && !Number.isFinite(desconto))) problemas.push('Valor inválido.');
  else if (quitar && desconto < 0) problemas.push('Desconto inválido.');
  else if (quitar && desconto >= saldo) problemas.push('O desconto não pode ser o saldo inteiro.');
  else if (valor <= 0) problemas.push('Digite o valor recebido.');
  else if (!quitar && valor > maximo + 0.004)
    problemas.push(`Valor maior que o total em aberto (${formatarMoeda(maximo)}). Não dá para deixar crédito por enquanto.`);
  if (ajustar && Number.isFinite(valor) && valor > 0) {
    if (linhas.some((l) => !Number.isFinite(l.valor) || l.valor < 0)) problemas.push('Há valor inválido na distribuição.');
    else {
      const soma = arred(linhas.reduce((s, l) => s + dinheiroLinha(l), 0));
      if (Math.abs(soma - valor) > 0.004)
        problemas.push(`A distribuição soma ${formatarMoeda(soma)}, mas o valor recebido é ${formatarMoeda(valor)}.`);
      for (const l of linhas)
        if (l.valor + l.desconto > l.saldo + 0.004) problemas.push(`${rotuloParcela(l.parcela)}: passa do saldo (${formatarMoeda(l.saldo)}).`);
    }
  }

  if (cliente === undefined || parcelas === undefined) return <p className="discreto">Carregando…</p>;
  if (!cliente) return <p className="erro">Cliente não encontrada neste aparelho.</p>;

  function ligarAjuste() {
    setManual(Object.fromEntries(auto.map((l) => [l.parcela.id, l.valor ? moedaParaCampo(dinheiroLinha(l)) : ''])));
    setAjustar(true);
  }

  async function confirmar() {
    if (problemas.length || !cliente) return;
    setSalvando(true);
    setErroSalvar(null);
    const pid = crypto.randomUUID();
    const usadas = linhas.filter((l) => l.valor + l.desconto > 0);
    // Registro do que foi dispensado: multa e juros sobre o principal pago nas parcelas vencidas.
    const dispensado = dispensar
      ? arred(
          usadas.reduce((s, l) => {
            const e = encargosSobre(l.valor, fatorEncargos(l.parcela, hoje));
            return s + e.multa + e.juros;
          }, 0),
        )
      : 0;
    const pagamento: PagamentoLocal = {
      id: pid,
      codigo: codigoCurto(pid),
      data: new Date().toISOString(),
      cliente_id: cliente.id,
      cliente: { id: cliente.id, nome: cliente.nome, telefone: cliente.telefone, cpf: cliente.cpf },
      valor: arred(valor),
      desconto: arred(descontoOk),
      multa: multaTotal,
      juros: jurosTotal,
      encargos_dispensados: dispensado,
      forma,
      observacoes: observacoes.trim(),
      itens: usadas.map((l) => ({
        id: crypto.randomUUID(),
        parcela_id: l.parcela.id,
        rotulo: rotuloParcela(l.parcela),
        saldo_antes: l.saldo,
        valor: arred(l.valor),
        desconto: arred(l.desconto),
        multa: l.multa,
        juros: l.juros,
        dias_atraso: l.dias,
      })),
      saldo_restante: arred(saldo - principalPago - descontoOk),
      situacao: 'pendente',
      avisos: [],
      erro: null,
    };
    try {
      await salvarPagamentoLocal(pagamento);
      navigate(`/pagamentos/${pid}`, { replace: true });
    } catch (e) {
      setErroSalvar(`Não foi possível salvar: ${(e as Error).message}`);
      setSalvando(false);
    }
  }

  const prontoParaPrevia = Number.isFinite(valor) && valor > 0 && valor <= maximo + 0.004;

  return (
    <section className="venda">
      <Link to={`/clientes/${cliente.id}`} className="voltar">
        ← {cliente.nome}
      </Link>
      <div className="cabecalho-pagina" style={{ marginTop: 6 }}>
        <h1>Receber</h1>
        <span className="discreto">Em aberto: {formatarMoeda(saldo)}</span>
      </div>

      <BlocoImportadoSeAConferir clienteId={cliente.id} />

      {encargos.total > 0 && (
        <div className={`bloco bloco-encargos${dispensar ? ' dispensado' : ''}`}>
          <h2>Em atraso</h2>
          <p className="linha-valor">
            <span>Valor original vencido</span>
            <strong>{formatarMoeda(encargos.original_vencido)}</strong>
          </p>
          <p className="linha-valor encargo">
            <span>Multa</span>
            <span>{formatarMoeda(encargos.multa)}</span>
          </p>
          <p className="linha-valor encargo">
            <span>Juros</span>
            <span>{formatarMoeda(encargos.juros)}</span>
          </p>
          <p className="linha-valor">
            <span>Saldo total atualizado</span>
            <strong>{formatarMoeda(dispensar ? saldo : arred(saldo + encargos.total))}</strong>
          </p>
          <button className={`botao mini${dispensar ? '' : ' discreto'}`} onClick={() => setDispensar(!dispensar)}>
            {dispensar ? 'Cobrar multa e juros' : 'Dispensar multa e juros'}
          </button>
          {dispensar && <p className="discreto pequeno">Dispensado neste pagamento (fica registrado).</p>}
        </div>
      )}

      <div className="bloco">
        <h2>Quanto ela pagou?</h2>
        {quitar ? (
          <>
            <p className="valor-quitar">
              <span>Quitar tudo</span>
              <strong>{formatarMoeda(Number.isFinite(valor) ? valor : 0)}</strong>
            </p>
            <label>
              Desconto na quitação (opcional)
              <input
                inputMode="decimal"
                placeholder="0,00"
                value={descontoTxt}
                onChange={(e) => setDescontoTxt(e.target.value)}
                className="campo-desconto"
              />
            </label>
            <button
              className="botao mini discreto"
              onClick={() => {
                setQuitar(false);
                setDescontoTxt('');
              }}
            >
              Voltar a digitar o valor
            </button>
          </>
        ) : (
          <div className="linha-busca">
            <input
              className="campo-valor"
              inputMode="decimal"
              placeholder="R$ 0,00"
              value={valorTxt}
              onChange={(e) => setValorTxt(e.target.value)}
              autoFocus
            />
            <button
              className="botao"
              onClick={() => {
                setQuitar(true);
                setAjustar(false);
              }}
            >
              Quitar tudo
            </button>
          </div>
        )}

        <div className="sub">
          <span className="rotulo">Forma</span>
          <div className="opcoes opcoes-4">
            {FORMAS_RECEBIMENTO.map((f) => (
              <button key={f.valor} className={forma === f.valor ? 'ativo' : ''} onClick={() => setForma(f.valor)}>
                {f.rotulo}
              </button>
            ))}
          </div>
        </div>
      </div>

      {prontoParaPrevia && (
        <div className="bloco">
          <div className="cabecalho-pagina" style={{ marginBottom: 4, alignItems: 'center' }}>
            <h2 style={{ margin: 0 }}>Como fica</h2>
            {quitar ? null : ajustar ? (
              <button className="botao mini discreto" onClick={() => setAjustar(false)}>
                Distribuir automático
              </button>
            ) : (
              <button className="botao mini discreto" onClick={ligarAjuste}>
                Ajustar na mão
              </button>
            )}
          </div>
          <ul className="lista-receber">
            {linhas.map((l) => {
              const usada = l.valor + l.desconto > 0;
              return (
                <li key={l.parcela.id} className={usada ? '' : 'intocada'}>
                  <span className="res-texto">
                    <span>{rotuloParcela(l.parcela)}</span>
                    <span className="discreto pequeno">
                      {usada && Number.isFinite(l.valor) ? descreverLinha(l) : `saldo ${formatarMoeda(l.saldo)}`}
                      {l.dias > 0 && ` · ${l.dias} dia${l.dias > 1 ? 's' : ''} de atraso`}
                    </span>
                  </span>
                  {ajustar ? (
                    <input
                      className="campo-desconto"
                      inputMode="decimal"
                      placeholder="0,00"
                      value={manual[l.parcela.id] ?? ''}
                      onChange={(e) => setManual({ ...manual, [l.parcela.id]: e.target.value })}
                    />
                  ) : (
                    usada && <strong>{formatarMoeda(dinheiroLinha(l))}</strong>
                  )}
                </li>
              );
            })}
          </ul>
          {problemas.length === 0 && (
            <p className="linha-valor" style={{ marginTop: 10 }}>
              <span>Fica em aberto</span>
              <strong>{formatarMoeda(arred(saldo - principalPago - descontoOk))}</strong>
            </p>
          )}
          {problemas.length === 0 && multaTotal + jurosTotal > 0 && (
            <p className="discreto pequeno" style={{ margin: '4px 0 0' }}>
              Do valor recebido: {formatarMoeda(principalPago)} das parcelas + multa {formatarMoeda(multaTotal)} + juros{' '}
              {formatarMoeda(jurosTotal)}
            </p>
          )}
        </div>
      )}

      <details className="sub bloco">
        <summary>Observação</summary>
        <textarea rows={2} value={observacoes} onChange={(e) => setObservacoes(e.target.value)} />
      </details>

      {(quitar || (Number.isFinite(valor) && valor > 0)) && problemas.length > 0 && (
        <ul className="erro lista-problemas">
          {problemas.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      {erroSalvar && <p className="erro">{erroSalvar}</p>}

      <div className="barra-total">
        <div>
          <span className="discreto pequeno">Recebido</span>
          <span className="total">{formatarMoeda(Number.isFinite(valor) ? valor : 0)}</span>
        </div>
        <button className="botao primario grande" disabled={!!problemas.length || salvando} onClick={() => void confirmar()}>
          {salvando ? 'Salvando…' : 'Confirmar'}
        </button>
      </div>
    </section>
  );
}

/** No Receber, só lembra do saldo importado se a cliente ainda não foi conferida. */
function BlocoImportadoSeAConferir({ clienteId }: { clienteId: string }) {
  const importado = useLiveQuery(() => db.importados.get(clienteId), [clienteId]);
  if (!importado || importado.conferido_em) return null;
  return (
    <div style={{ marginBottom: 12 }}>
      <BlocoImportado clienteId={clienteId} compacto />
    </div>
  );
}
