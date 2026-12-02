const moeda = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

export function formatarMoeda(valor: number | null | undefined): string {
  return moeda.format(valor ?? 0);
}

/** Valor para exibir num campo de texto: 1234.5 -> "1234,50". */
export function moedaParaCampo(valor: number | null | undefined): string {
  if (valor === null || valor === undefined) return '';
  return valor.toFixed(2).replace('.', ',');
}

/** Lê "1.234,56", "1234,56" ou "1234.56". Vazio vira null; texto inválido vira NaN. */
export function lerMoeda(texto: string): number | null {
  const t = texto.trim().replace(/\s|R\$/g, '');
  if (!t) return null;
  const normal = t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t;
  const n = Number(normal);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : NaN;
}

export function hojeISO(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
