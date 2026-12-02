import { useState, useSyncExternalStore } from 'react';
import { offlineSimulado, ouvirRede, simularOffline } from '../demo/rede';

/** Faixa fixa da demonstração: avisa que os dados são fictícios e dá os controles da demo. */
export function FaixaDemo() {
  const offline = useSyncExternalStore(ouvirRede, offlineSimulado);
  const [restaurando, setRestaurando] = useState(false);

  async function restaurar() {
    if (!confirm('Apagar tudo o que foi feito na demonstração e voltar aos dados de exemplo?')) return;
    setRestaurando(true);
    const { apagarDadosDemo } = await import('../demo/servidor');
    await apagarDadosDemo();
    location.reload();
  }

  return (
    <div className="faixa-demo">
      <span>
        <strong>Demonstração</strong> · dados fictícios, guardados só neste navegador
      </span>
      <label className="faixa-demo-opcao">
        <input type="checkbox" checked={offline} onChange={(e) => simularOffline(e.target.checked)} />
        Simular sem internet
      </label>
      <button type="button" className="botao discreto" onClick={() => void restaurar()} disabled={restaurando}>
        {restaurando ? 'Restaurando…' : 'Restaurar dados de exemplo'}
      </button>
    </div>
  );
}
