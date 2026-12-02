/**
 * Leitura de planilhas CSV (exportadas do Excel, Google Planilhas ou de outro
 * sistema). Aceita separador ";" ou ",", aspas e quebras de linha dentro de
 * aspas. A primeira linha é o cabeçalho; os nomes das colunas são
 * normalizados (minúsculas, sem acento, espaços viram "_").
 */
export type LinhaCsv = Record<string, string>;

function chave(t: string): string {
  return t
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_');
}

export function lerCsv(texto: string): LinhaCsv[] {
  const limpo = texto.replace(/^﻿/, '');
  const primeira = limpo.split(/\r?\n/, 1)[0] ?? '';
  const sep = (primeira.match(/;/g)?.length ?? 0) >= (primeira.match(/,/g)?.length ?? 0) ? ';' : ',';
  const linhas: string[][] = [];
  let campo = '';
  let linha: string[] = [];
  let aspas = false;
  for (let i = 0; i < limpo.length; i++) {
    const c = limpo[i];
    if (aspas) {
      if (c === '"' && limpo[i + 1] === '"') {
        campo += '"';
        i++;
      } else if (c === '"') aspas = false;
      else campo += c;
    } else if (c === '"') aspas = true;
    else if (c === sep) {
      linha.push(campo);
      campo = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && limpo[i + 1] === '\n') i++;
      linha.push(campo);
      linhas.push(linha);
      linha = [];
      campo = '';
    } else campo += c;
  }
  if (campo || linha.length) {
    linha.push(campo);
    linhas.push(linha);
  }
  const [cab, ...resto] = linhas.filter((l) => l.some((c) => c.trim()));
  if (!cab) return [];
  const nomes = cab.map(chave);
  return resto.map((l) => Object.fromEntries(nomes.map((n, k) => [n, (l[k] ?? '').trim()])));
}

/** "1.234,56" ou "1234.56" → "1234.56"; vazio → "". */
export function numeroCsv(t: string | undefined): string {
  const s = (t ?? '').replace(/[R$\s]/g, '');
  if (!s) return '';
  const n = s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s;
  return Number.isFinite(Number(n)) ? n : '';
}

/** "31/12/2025" ou "2025-12-31" → "2025-12-31"; inválida → "". */
export function dataCsv(t: string | undefined): string {
  const s = (t ?? '').trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return '';
}
