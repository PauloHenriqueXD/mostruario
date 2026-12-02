import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { cancelarVenda, previaCancelamento, type PreviaCancelamento } from '../lib/correcoes';
import { formatarMoeda } from '../lib/formato';
import type { VendaLocal } from '../lib/local';
import { CHAVE_RASCUNHO, rascunhoDeEdicao } from '../paginas/Vender';
import { useConfirmacao } from './Confirmacao';
import { useEstadoSinc } from './StatusSinc';

type Modo = null | 'cancelar' | 'editar';

function dataBR(iso: string) {
  return iso.slice(0, 10).split('-').reverse().join('/');
}

/**
 * "Corrigir esta venda" (só com internet): cancelar ou editar.
 * Editar = cancelar e refazer com os dados pré-preenchidos (a nova fica ligada
 * à original e o que já foi pago vira crédito da cliente, usado na nova).
 */
export function CorrigirVenda({ venda, aoMudar }: { venda: VendaLocal; aoMudar: () => void }) {
  const sinc = useEstadoSinc();
  const navegar = useNavigate();
  const [confirmar, dialogo] = useConfirmacao();
  const [modo, setModo] = useState<Modo>(null);
  const [previa, setPrevia] = useState<PreviaCancelamento | null>(null);
  const [motivo, setMotivo] = useState('');
  const [destino, setDestino] = useState<'estornar' | 'credito' | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [feito, setFeito] = useState<string | null>(null);

  if (venda.cancelada) return feito ? <p className="status">{feito}</p> : null;
  if (venda.situacao !== 'enviada' || !venda.numero) return null;
  if (!sinc.online)
    return <p className="aviso-offline pequeno">Para cancelar ou editar esta venda, abra com internet.</p>;

  async function abrir(m: Exclude<Modo, null>) {
    setErro(null);
    setFeito(null);
    setModo(m);
    setPrevia(null);
    setDestino(null);
    try {
      setPrevia(await previaCancelamento(venda.id));
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  const recebido = previa?.recebido_dinheiro ?? 0;
  const precisaDestino = modo === 'cancelar' && recebido > 0.004;

  async function cancelar() {
    setErro(null);
    if (!motivo.trim()) return setErro('Escreva o motivo.');
    if (precisaDestino && !destino) return setErro('Escolha o que fazer com o dinheiro já recebido.');
    if (!(await confirmar(`Cancelar a venda nº ${venda.numero}? Não dá para desfazer.`, { confirmar: 'Cancelar venda', perigo: true })))
      return;
    setOcupado(true);
    try {
      const r = await cancelarVenda(venda.id, motivo.trim(), precisaDestino ? destino : null);
      setFeito(
        [
          'Venda cancelada.',
          r.pecas ? `${r.pecas} peça${r.pecas > 1 ? 's' : ''} de volta ao estoque.` : '',
          r.credito > 0 ? `${formatarMoeda(r.credito)} de crédito para a cliente.` : '',
          r.estornado > 0 ? `Devolver ${formatarMoeda(r.estornado)} à cliente.` : '',
        ]
          .filter(Boolean)
          .join(' '),
      );
      setModo(null);
      aoMudar();
    } catch (e) {
      setErro((e as Error).message);
    } finally {
      setOcupado(false);
    }
  }

  async function editar() {
    setErro(null);
    if (!motivo.trim()) return setErro('Escreva o motivo.');
    if (!previa) return;
    if (previa.renegociadas > 0) return setErro('Esta venda tem parcelas renegociadas: desfaça a renegociação da cliente antes.');
    const atual = localStorage.getItem(CHAVE_RASCUNHO);
    if (atual && (JSON.parse(atual) as { itens?: unknown[] }).itens?.length) {
      if (!(await confirmar('Há uma venda em andamento na tela de venda. Descartar para editar esta?', { confirmar: 'Descartar', perigo: true })))
        return;
    }
    const devolver: Record<string, number> = {};
    for (const i of venda.itens) if (i.peca_id) devolver[i.peca_id] = (devolver[i.peca_id] ?? 0) + i.quantidade;
    const rascunho = rascunhoDeEdicao(venda, {
      vendaId: venda.id,
      numero: venda.numero,
      motivo: motivo.trim(),
      clienteId: venda.cliente?.id ?? null,
      credito: Math.round((previa.recebido_dinheiro + previa.recebido_credito) * 100) / 100,
      devolver,
    });
    localStorage.setItem(CHAVE_RASCUNHO, JSON.stringify(rascunho));
    navegar('/vender');
  }

  return (
    <div className="cartao bloco-corrigir">
      {dialogo}
      {feito && <p className="status">{feito}</p>}
      {!modo ? (
        <details>
          <summary>Corrigir esta venda</summary>
          <div className="acoes-importado">
            <button className="botao" onClick={() => void abrir('editar')}>
              Editar venda
            </button>
            <button className="botao perigo" onClick={() => void abrir('cancelar')}>
              Cancelar venda
            </button>
          </div>
          <p className="discreto pequeno">
            Editar = cancelar esta e refazer com os dados já preenchidos (itens, preço, desconto e pagamento). O que já foi pago passa
            para a venda nova.
          </p>
        </details>
      ) : (
        <>
          <h3>{modo === 'cancelar' ? `Cancelar a venda nº ${venda.numero}` : `Editar a venda nº ${venda.numero}`}</h3>
          {!previa && !erro && <p className="discreto">Conferindo a venda…</p>}
          {previa && (
            <ul className="lista-efeitos">
              {previa.pecas > 0 && (
                <li>
                  {previa.pecas} peça{previa.pecas > 1 ? 's voltam' : ' volta'} para o estoque
                </li>
              )}
              {previa.parcelas_abertas > 0 && (
                <li>
                  {previa.parcelas_abertas} parcela{previa.parcelas_abertas > 1 ? 's' : ''} em aberto ({formatarMoeda(previa.saldo_aberto)})
                  {modo === 'cancelar' ? ' cancelada' + (previa.parcelas_abertas > 1 ? 's' : '') : ' refeita' + (previa.parcelas_abertas > 1 ? 's' : '')}
                </li>
              )}
              {previa.cartao && (
                <li>
                  Recebível do cartão de {formatarMoeda(previa.cartao.liquido)} ({dataBR(previa.cartao.data_prevista)}) cancelado
                  {previa.cartao.conferido && modo === 'cancelar' && (
                    <strong className="erro-texto"> · o dinheiro já caiu: faça o estorno na maquininha</strong>
                  )}
                </li>
              )}
              {previa.recebido_credito > 0 && <li>{formatarMoeda(previa.recebido_credito)} pagos com crédito voltam como crédito</li>}
              {modo === 'editar' && recebido > 0 && (
                <li>
                  {formatarMoeda(recebido)} já recebidos viram crédito da cliente e abatem da venda nova
                </li>
              )}
              {previa.renegociadas > 0 && (
                <li className="erro-texto">Tem parcelas renegociadas: desfaça a renegociação na ficha da cliente antes.</li>
              )}
            </ul>
          )}
          {precisaDestino && (
            <div className="sub">
              <span className="rotulo">Já recebido: {formatarMoeda(recebido)}. O que fazer?</span>
              <div className="opcoes">
                <button type="button" className={destino === 'estornar' ? 'ativo' : ''} onClick={() => setDestino('estornar')}>
                  Devolvi o dinheiro
                </button>
                <button
                  type="button"
                  className={destino === 'credito' ? 'ativo' : ''}
                  disabled={!venda.cliente}
                  onClick={() => setDestino('credito')}
                >
                  Fica de crédito
                </button>
              </div>
              {!venda.cliente && <span className="discreto pequeno">Venda sem cliente: só dá para devolver.</span>}
            </div>
          )}
          <div className="sub">
            <label className="rotulo" htmlFor="motivo-correcao">
              Motivo
            </label>
            <input
              id="motivo-correcao"
              placeholder={modo === 'cancelar' ? 'Ex.: cliente desistiu' : 'Ex.: preço errado'}
              value={motivo}
              onChange={(e) => setMotivo(e.target.value)}
              autoFocus
            />
          </div>
          <div className="acoes">
            <button className="botao discreto" onClick={() => setModo(null)}>
              Voltar
            </button>
            {modo === 'cancelar' ? (
              <button className="botao perigo" disabled={ocupado || !previa} onClick={() => void cancelar()}>
                {ocupado ? 'Cancelando…' : 'Cancelar venda'}
              </button>
            ) : (
              <button className="botao primario" disabled={!previa} onClick={() => void editar()}>
                Continuar para editar
              </button>
            )}
          </div>
        </>
      )}
      {erro && <p className="erro pequeno">{erro}</p>}
    </div>
  );
}
