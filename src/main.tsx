import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { MODO_DEMO } from './demo/modo';
import './estilo.css';

const raiz = createRoot(document.getElementById('root')!);

function mostrarApp() {
  raiz.render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

/**
 * Demo: liga o "servidor" no navegador (Postgres em WASM com dados
 * fictícios) e entra com o usuário de demonstração antes de abrir o app.
 */
async function iniciarDemo() {
  const tela = (msg: string) =>
    raiz.render(
      <div className="tela-centro">
        <div className="cartao aviso">
          <p>
            <strong>Mostruário · demonstração</strong>
          </p>
          <p className="discreto">{msg}</p>
        </div>
      </div>,
    );
  tela('Preparando a demonstração…');
  try {
    const { instalarRede } = await import('./demo/rede');
    instalarRede();
    const servidor = await import('./demo/servidor');
    const { supabase, usarFotosDemo, chaveSessaoLocal } = await import('./lib/supabase');
    const offline = !navigator.onLine;
    // Sem rede (ou simulando), o "servidor" recusa como recusaria de verdade;
    // o banco local precisa existir mesmo assim, então liga direto.
    await servidor.iniciarServidor(tela);
    usarFotosDemo(servidor.urlFotoDemo);
    if (!localStorage.getItem(chaveSessaoLocal) && !offline) {
      await supabase.auth.signInWithPassword({ email: 'demo@exemplo.com', password: 'demo' });
    }
    mostrarApp();
  } catch (e) {
    console.error(e);
    tela('Não foi possível abrir a demonstração neste navegador. ' + (e instanceof Error ? e.message : ''));
  }
}

if (MODO_DEMO) void iniciarDemo();
else mostrarApp();
