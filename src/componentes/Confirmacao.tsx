import { useCallback, useRef, useState, type ReactNode } from 'react';

interface Pedido {
  mensagem: string;
  confirmar: string;
  perigo: boolean;
}

/**
 * Confirmação dentro da própria tela (no lugar do confirm() do navegador,
 * que alguns navegadores e o modo app do iPhone bloqueiam ou escondem).
 *
 *   const [confirmar, dialogo] = useConfirmacao();
 *   if (!(await confirmar('Remover esta foto?', { confirmar: 'Remover', perigo: true }))) return;
 *   ...
 *   return <>{dialogo} ...</>;
 */
export function useConfirmacao(): [
  (mensagem: string, opcoes?: { confirmar?: string; perigo?: boolean }) => Promise<boolean>,
  ReactNode,
] {
  const [pedido, setPedido] = useState<Pedido | null>(null);
  const resolver = useRef<((ok: boolean) => void) | null>(null);

  const pedir = useCallback((mensagem: string, opcoes?: { confirmar?: string; perigo?: boolean }) => {
    setPedido({ mensagem, confirmar: opcoes?.confirmar ?? 'Confirmar', perigo: opcoes?.perigo ?? false });
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve;
    });
  }, []);

  const responder = (ok: boolean) => {
    resolver.current?.(ok);
    resolver.current = null;
    setPedido(null);
  };

  const dialogo = pedido ? (
    <div className="fundo-modal" onClick={() => responder(false)}>
      <div className="cartao modal" role="alertdialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <p>{pedido.mensagem}</p>
        <div className="acoes">
          <button type="button" className="botao discreto" onClick={() => responder(false)}>
            Cancelar
          </button>
          <button
            type="button"
            className={`botao ${pedido.perigo ? 'perigo' : 'primario'}`}
            autoFocus
            onClick={() => responder(true)}
          >
            {pedido.confirmar}
          </button>
        </div>
      </div>
    </div>
  ) : null;

  return [pedir, dialogo];
}
