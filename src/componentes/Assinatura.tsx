import { useEffect, useRef, useState } from 'react';

/**
 * Quadro para a cliente assinar com o dedo.
 * Devolve um PNG (data URL) reduzido, com fundo transparente.
 */
export function Assinatura({ onSalvar, onCancelar }: { onSalvar: (png: string) => void; onCancelar: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const desenhando = useRef(false);
  const ultimo = useRef<{ x: number; y: number } | null>(null);
  const [vazio, setVazio] = useState(true);

  useEffect(() => {
    const c = canvas.current!;
    const ajustar = () => {
      const r = c.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      c.width = Math.round(r.width * dpr);
      c.height = Math.round(r.height * dpr);
      const ctx = c.getContext('2d')!;
      ctx.scale(dpr, dpr);
      ctx.lineWidth = 2.4;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = '#1c1a19';
      setVazio(true);
    };
    ajustar();
    window.addEventListener('resize', ajustar);
    return () => window.removeEventListener('resize', ajustar);
  }, []);

  function ponto(e: React.PointerEvent) {
    const r = canvas.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  function comecar(e: React.PointerEvent) {
    e.preventDefault();
    canvas.current!.setPointerCapture(e.pointerId);
    desenhando.current = true;
    ultimo.current = ponto(e);
    const ctx = canvas.current!.getContext('2d')!;
    ctx.beginPath();
    ctx.arc(ultimo.current.x, ultimo.current.y, 1.2, 0, Math.PI * 2);
    ctx.fillStyle = '#1c1a19';
    ctx.fill();
    setVazio(false);
  }

  function mover(e: React.PointerEvent) {
    if (!desenhando.current || !ultimo.current) return;
    e.preventDefault();
    const p = ponto(e);
    const ctx = canvas.current!.getContext('2d')!;
    ctx.beginPath();
    ctx.moveTo(ultimo.current.x, ultimo.current.y);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
    ultimo.current = p;
  }

  function parar() {
    desenhando.current = false;
    ultimo.current = null;
  }

  function limpar() {
    const c = canvas.current!;
    c.getContext('2d')!.clearRect(0, 0, c.width, c.height);
    setVazio(true);
  }

  function salvar() {
    // Reduz para no máximo 600 px de largura (fica com ~10–30 KB).
    const c = canvas.current!;
    const escala = Math.min(1, 600 / c.width);
    const saida = document.createElement('canvas');
    saida.width = Math.round(c.width * escala);
    saida.height = Math.round(c.height * escala);
    saida.getContext('2d')!.drawImage(c, 0, 0, saida.width, saida.height);
    onSalvar(saida.toDataURL('image/png'));
  }

  return (
    <div className="fundo-modal">
      <div className="cartao modal modal-assinatura" role="dialog" aria-modal="true" aria-label="Assinatura">
        <p>Assinatura da cliente</p>
        <div className="quadro-assinatura">
          <canvas
            ref={canvas}
            onPointerDown={comecar}
            onPointerMove={mover}
            onPointerUp={parar}
            onPointerCancel={parar}
            onPointerLeave={parar}
          />
          <span className="linha-assinatura" />
        </div>
        <div className="acoes">
          <button type="button" className="botao discreto" onClick={onCancelar}>
            Cancelar
          </button>
          <button type="button" className="botao" onClick={limpar} disabled={vazio}>
            Limpar
          </button>
          <button type="button" className="botao primario" onClick={salvar} disabled={vazio}>
            Salvar
          </button>
        </div>
      </div>
    </div>
  );
}
