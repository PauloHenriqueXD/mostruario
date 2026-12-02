import { useLiveQuery } from 'dexie-react-hooks';
import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { listaCobrar, somarDias } from '../lib/cobranca';
import { formatarMoeda, hojeISO } from '../lib/formato';
import { db, saldoParcela } from '../lib/local';
import { arred } from '../lib/venda';

/**
 * Resumo do dia (no início do app): o que vence hoje, quem cobrar, o que entra
 * do cartão amanhã e as contas a pagar da semana. Usa os dados do aparelho,
 * então funciona offline. Some quando não há nada.
 */
export function ResumoDia() {
  const parcelas = useLiveQuery(() => db.parcelas.toArray(), []);
  const lembretes = useLiveQuery(() => db.lembretes.toArray(), []);
  const recebiveis = useLiveQuery(() => db.recebiveis.toArray(), []);
  const contas = useLiveQuery(() => db.contas.toArray(), []);
  const cfg = useLiveQuery(() => db.config.get(1), []);
  const hoje = hojeISO();

  const r = useMemo(() => {
    const amanha = somarDias(hoje, 1);
    const fimSemana = somarDias(hoje, 6);
    const vencemHoje = (parcelas ?? []).filter((p) => p.status === 'aberta' && p.vencimento === hoje && saldoParcela(p) > 0.004);
    const cobrar = listaCobrar(parcelas ?? [], lembretes ?? [], hoje, cfg);
    const cartao = (recebiveis ?? []).filter((x) => !x.conferido_em && x.data_prevista === amanha);
    const semana = (contas ?? []).filter((c) => c.vencimento <= fimSemana);
    return {
      vencemHoje: { n: vencemHoje.length, valor: arred(vencemHoje.reduce((s, p) => s + saldoParcela(p), 0)) },
      cobrar: cobrar.length,
      atrasos: cobrar.filter((c) => c.tipo === 'atraso').length,
      cartao: arred(cartao.reduce((s, x) => s + x.liquido, 0)),
      contas: {
        n: semana.length,
        valor: arred(semana.reduce((s, c) => s + c.valor - c.valor_pago, 0)),
        atrasadas: semana.filter((c) => c.vencimento < hoje).length,
      },
    };
  }, [parcelas, lembretes, recebiveis, contas, hoje, cfg]);

  if (!parcelas) return null;
  const nada = !r.vencemHoje.n && !r.cobrar && !r.cartao && !r.contas.n;
  if (nada) return null;

  return (
    <div className="cartao resumo-dia">
      <h2>Resumo do dia</h2>
      <ul>
        {r.vencemHoje.n > 0 && (
          <li>
            <Link to="/receber">
              <span>
                Vence{r.vencemHoje.n > 1 ? 'm' : ''} hoje: {r.vencemHoje.n} parcela{r.vencemHoje.n > 1 ? 's' : ''}
              </span>
              <strong>{formatarMoeda(r.vencemHoje.valor)}</strong>
            </Link>
          </li>
        )}
        {r.cobrar > 0 && (
          <li>
            <Link to="/cobrar">
              <span>
                Cobrar hoje: {r.cobrar} cliente{r.cobrar > 1 ? 's' : ''}
                {r.atrasos > 0 && <span className="erro-texto"> ({r.atrasos} em atraso)</span>}
              </span>
              <strong>WhatsApp ›</strong>
            </Link>
          </li>
        )}
        {r.cartao > 0 && (
          <li>
            <Link to="/cartao">
              <span>Entra do cartão amanhã</span>
              <strong>{formatarMoeda(r.cartao)}</strong>
            </Link>
          </li>
        )}
        {r.contas.n > 0 && (
          <li>
            <Link to="/contas">
              <span>
                Contas a pagar na semana: {r.contas.n}
                {r.contas.atrasadas > 0 && <span className="erro-texto"> ({r.contas.atrasadas} atrasada{r.contas.atrasadas > 1 ? 's' : ''})</span>}
              </span>
              <strong>{formatarMoeda(r.contas.valor)}</strong>
            </Link>
          </li>
        )}
      </ul>
    </div>
  );
}
