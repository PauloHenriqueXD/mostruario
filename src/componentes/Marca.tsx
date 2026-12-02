/** Marca do Mostruário: um quadrado com três "vitrines" e o nome. */
export function SimboloMarca({ tamanho = 32 }: { tamanho?: number }) {
  return (
    <svg width={tamanho} height={tamanho} viewBox="0 0 64 64" aria-hidden="true">
      <rect width="64" height="64" rx="14" fill="#0f766e" />
      <rect x="12" y="16" width="12" height="32" rx="3" fill="#ffffff" />
      <rect x="26" y="24" width="12" height="24" rx="3" fill="#99d5cd" />
      <rect x="40" y="12" width="12" height="36" rx="3" fill="#ffffff" />
    </svg>
  );
}

export function Marca({ grande = false }: { grande?: boolean }) {
  return (
    <span className={`marca${grande ? ' marca-grande' : ''}`}>
      <SimboloMarca tamanho={grande ? 48 : 30} />
      <span className="marca-texto">Mostruário</span>
    </span>
  );
}
