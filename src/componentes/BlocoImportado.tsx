import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { formatarMoeda } from '../lib/formato';
import { db } from '../lib/local';
import { salvarSaldoLocal, sincronizar } from '../lib/sincronizacao';
import { supabase } from '../lib/supabase';
import { dataCurta, diaLocal } from '../paginas/DefinirSaldo';
import { useConfirmacao } from './Confirmacao';
import { useEstadoSinc } from './StatusSinc';

/**
 * Saldo importado (planilha de abertura) na ficha da cliente: o valor que
 * veio da importação é só referência e não é cobrado até ser conferido com a
 * cliente ("Definir saldo atual" ou "Não deve nada").
 */
export function BlocoImportado({ clienteId, compacto = false }: { clienteId: string; compacto?: boolean }) {
  const importado = useLiveQuery(() => db.importados.get(clienteId).then((l) => l ?? null), [clienteId]);
  const pendente = useLiveQuery(
    () => db.saldos.where('cliente_id').equals(clienteId).filter((s) => s.situacao !== 'enviada').count(),
    [clienteId],
  );
  const sinc = useEstadoSinc();
  const [confirmar, dialogo] = useConfirmacao();
  const [erro, setErro] = useState<string | null>(null);
  const [refazendo, setRefazendo] = useState(false);
  const [motivo, setMotivo] = useState('');
  const [ocupado, setOcupado] = useState(false);

  if (!importado) return null;
  const conferido = !!importado.conferido_em;

  async function naoDeve() {
    // Atalho na própria ficha: o mesmo que "Não deve nada" na tela do saldo.
    const cliente = await db.clientes.get(clienteId);
    if (!cliente) return;
    if (!(await confirmar(`Confirmar que ${cliente.nome} não deve nada do saldo importado? Isso só pode ser feito uma vez.`, { confirmar: 'Não deve nada' })))
      return;
    try {
      await salvarSaldoLocal({
        id: crypto.randomUUID(),
        cliente_id: clienteId,
        cliente_nome: cliente.nome,
        data: new Date().toISOString(),
        valor_total: 0,
        observacoes: '',
        parcelas: [],
        situacao: 'pendente',
        avisos: [],
        erro: null,
      });
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  async function refazer() {
    setErro(null);
    if (!motivo.trim()) {
      setErro('Escreva o motivo.');
      return;
    }
    if (!(await confirmar('Refazer a conferência? As parcelas do saldo anterior serão canceladas.', { confirmar: 'Refazer', perigo: true })))
      return;
    setOcupado(true);
    const { error } = await supabase.rpc('refazer_saldo_anterior', { p_cliente: clienteId, p_motivo: motivo.trim() });
    setOcupado(false);
    if (error) {
      setErro(`Não foi possível refazer: ${error.message}`);
      return;
    }
    await db.importados.update(clienteId, { conferido_em: null, conferido_valor: null });
    setRefazendo(false);
    setMotivo('');
    await sincronizar();
  }

  return (
    <div className="cartao bloco-importado">
      {dialogo}
      <div className="cabecalho-importado">
        <h3>Saldo importado</h3>
        {conferido ? (
          <span className="selo-situacao enviada">
            conferido em {dataCurta(diaLocal(importado.conferido_em!))}
            {pendente ? ' · aguardando envio' : ''}
          </span>
        ) : (
          <span className="selo-situacao pendente">a conferir</span>
        )}
      </div>

      {conferido ? (
        <p className="pequeno discreto" style={{ margin: '4px 0 0' }}>
          {importado.conferido_valor ? `Saldo lançado: ${formatarMoeda(importado.conferido_valor)} (já está nas parcelas acima).` : 'Não devia nada.'}
          {importado.aberto > 0.004 && ` A importação marcava ${formatarMoeda(importado.aberto)}.`}
        </p>
      ) : (
        <>
          <p style={{ margin: '6px 0 2px' }}>
            Em aberto na importação: <strong>{formatarMoeda(importado.aberto)}</strong>
            {importado.parcelas_abertas > 0 && (
              <span className="discreto pequeno">
                {' '}
                · {importado.parcelas_abertas} parcela{importado.parcelas_abertas > 1 ? 's' : ''}
              </span>
            )}
          </p>
          <p className="discreto pequeno" style={{ margin: 0 }}>
            Confira com a cliente quanto ela deve hoje. Isso não é cobrado até você definir.
          </p>
          <div className="acoes-importado">
            <Link to={`/clientes/${clienteId}/saldo`} className="botao primario">
              Definir saldo atual
            </Link>
            {!compacto && (
              <button className="botao" onClick={() => void naoDeve()}>
                Não deve nada
              </button>
            )}
          </div>
        </>
      )}

      {!compacto && conferido && sinc.online && !pendente && (
        <div className="desfazer" style={{ padding: '10px 0 0' }}>
          {refazendo ? (
            <>
              <input placeholder="Motivo (ex.: valor digitado errado)" value={motivo} onChange={(e) => setMotivo(e.target.value)} autoFocus />
              <button className="botao mini" onClick={() => setRefazendo(false)}>
                Cancelar
              </button>
              <button className="botao mini perigo" disabled={ocupado} onClick={() => void refazer()}>
                {ocupado ? 'Refazendo…' : 'Refazer'}
              </button>
            </>
          ) : (
            <button className="botao mini discreto" onClick={() => setRefazendo(true)}>
              Refazer conferência
            </button>
          )}
        </div>
      )}
      {erro && <p className="erro pequeno">{erro}</p>}
    </div>
  );
}
