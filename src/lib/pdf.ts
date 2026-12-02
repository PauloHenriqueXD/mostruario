/**
 * PDFs gerados no próprio aparelho (funcionam offline):
 *  - comprovante de venda (não fiscal)
 *  - notas promissórias do crediário (uma por parcela, três por folha A4)
 *  - recibo de pagamento (Receber)
 */
import { jsPDF } from 'jspdf';
import { dataPorExtenso, valorPorExtenso } from './extenso';
import { formatarMoeda } from './formato';
import type { ConfigLocal, PagamentoLocal, VendaLocal } from './local';
import { nomeFormaRecebimento } from './recebimento';
import { descreverPagamento, rotuloVenda } from './venda';

const DESTAQUE: [number, number, number] = [15, 118, 110];
const BRANCO: [number, number, number] = [255, 255, 255];
const TINTA: [number, number, number] = [30, 41, 59];
const SUAVE: [number, number, number] = [100, 116, 139];
const LINHA: [number, number, number] = [226, 232, 240];

function dataBR(iso: string): string {
  const [a, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}/${a}`;
}

function dataHoraBR(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function cpfFormatado(cpf: string | null | undefined): string {
  const d = (cpf ?? '').replace(/\D/g, '');
  if (d.length === 11) return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`;
  if (d.length === 14) return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}`;
  return cpf ?? '';
}

function telefoneFormatado(t: string | null | undefined): string {
  const d = (t ?? '').replace(/\D/g, '');
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return t ?? '';
}

function enderecoCliente(v: VendaLocal): string {
  const c = v.cliente;
  if (!c) return '';
  const rua = [c.endereco, c.numero].filter(Boolean).join(', ');
  const cidade = [c.cidade, c.uf].filter(Boolean).join('/');
  return [rua, c.bairro, cidade].filter(Boolean).join(' · ');
}

/** Faixa colorida no topo da página, com o nome da loja. */
async function cabecalho(pdf: jsPDF, titulo: string, subtitulo: string, loja = 'Minha Loja') {
  const L = pdf.internal.pageSize.getWidth();
  pdf.setFillColor(...DESTAQUE);
  pdf.rect(0, 0, L, 30, 'F');
  pdf.setTextColor(...BRANCO);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(15);
  pdf.text(loja, 14, 18);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(17);
  pdf.text(titulo, L - 14, 16, { align: 'right' });
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(9);
  pdf.text(subtitulo, L - 14, 23, { align: 'right' });
}

function rodape(pdf: jsPDF, cfg: ConfigLocal | undefined) {
  const L = pdf.internal.pageSize.getWidth();
  const A = pdf.internal.pageSize.getHeight();
  pdf.setDrawColor(...LINHA);
  pdf.line(14, A - 16, L - 14, A - 16);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(11);
  pdf.setTextColor(...TINTA);
  pdf.text(cfg?.nome_loja || 'Minha Loja', 14, A - 9);
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(8);
  pdf.setTextColor(...SUAVE);
  const contato = [telefoneFormatado(cfg?.telefone), cfg?.instagram].filter(Boolean).join('  ·  ');
  if (contato) pdf.text(contato, L - 14, A - 9, { align: 'right' });
}

// ---------------------------------------------------------------------
// Comprovante
// ---------------------------------------------------------------------
export async function gerarComprovante(v: VendaLocal, cfg: ConfigLocal | undefined): Promise<Blob> {
  const pdf = new jsPDF({ unit: 'mm', format: 'a4', compress: true });
  const L = pdf.internal.pageSize.getWidth();
  const A = pdf.internal.pageSize.getHeight();
  const M = 14;
  await cabecalho(pdf, 'Comprovante de venda', `${rotuloVenda(v)} · ${dataHoraBR(v.data)}`, cfg?.nome_loja || undefined);

  let y = 46;
  pdf.setTextColor(...TINTA);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(10);
  pdf.text('Cliente', M, y);
  pdf.setFont('helvetica', 'normal');
  pdf.text(v.cliente?.nome ?? 'Não identificada', M + 22, y);
  if (v.cliente?.telefone) {
    pdf.setTextColor(...SUAVE);
    pdf.text(telefoneFormatado(v.cliente.telefone), L - M, y, { align: 'right' });
  }
  y += 10;

  // Tabela de itens
  const colQtd = L - M - 70;
  const colUnit = L - M - 35;
  pdf.setFillColor(246, 243, 238);
  pdf.rect(M, y - 5, L - 2 * M, 8, 'F');
  pdf.setFontSize(8.5);
  pdf.setTextColor(...SUAVE);
  pdf.text('PEÇA', M + 2, y);
  pdf.text('QTD', colQtd, y, { align: 'right' });
  pdf.text('UNITÁRIO', colUnit, y, { align: 'right' });
  pdf.text('TOTAL', L - M - 2, y, { align: 'right' });
  y += 8;
  pdf.setFontSize(10);
  for (const i of v.itens) {
    if (y > A - 70) {
      rodape(pdf, cfg);
      pdf.addPage();
      y = 20;
    }
    pdf.setTextColor(...TINTA);
    const desc = pdf.splitTextToSize(i.descricao, colQtd - M - 30 - 14) as string[];
    pdf.setFont('helvetica', 'bold');
    pdf.text(i.codigo, M + 2, y);
    pdf.setFont('helvetica', 'normal');
    pdf.text(desc, M + 30, y);
    pdf.text(String(i.quantidade), colQtd, y, { align: 'right' });
    pdf.text(formatarMoeda(i.preco_unitario), colUnit, y, { align: 'right' });
    pdf.text(formatarMoeda(i.preco_unitario * i.quantidade), L - M - 2, y, { align: 'right' });
    y += 5 * desc.length + 2;
    pdf.setDrawColor(...LINHA);
    pdf.line(M, y - 3, L - M, y - 3);
    y += 2;
  }

  // Totais
  y += 2;
  const linhaTotal = (rotulo: string, valor: string, forte = false) => {
    pdf.setFont('helvetica', forte ? 'bold' : 'normal');
    pdf.setFontSize(forte ? 14 : 10);
    pdf.setTextColor(...(forte ? TINTA : SUAVE));
    pdf.text(rotulo, colUnit, y, { align: 'right' });
    pdf.setTextColor(...TINTA);
    pdf.text(valor, L - M - 2, y, { align: 'right' });
    y += forte ? 8 : 6;
  };
  if (v.desconto > 0) {
    linhaTotal('Subtotal', formatarMoeda(v.subtotal));
    linhaTotal('Desconto', `- ${formatarMoeda(v.desconto)}`);
  }
  linhaTotal('Total', formatarMoeda(v.total), true);

  // Pagamento
  y += 4;
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(10);
  pdf.setTextColor(...TINTA);
  pdf.text('Pagamento', M, y);
  pdf.setFont('helvetica', 'normal');
  pdf.text(descreverPagamento(v), M + 22, y);
  y += 7;

  if (v.parcelas.length) {
    pdf.setFontSize(9);
    const largura = (L - 2 * M) / 3;
    v.parcelas.forEach((p, k) => {
      const col = k % 3;
      if (col === 0 && k > 0) y += 5;
      const x = M + col * largura;
      pdf.setTextColor(...SUAVE);
      pdf.text(`${p.numero}/${p.total_parcelas}`, x, y);
      pdf.setTextColor(...TINTA);
      pdf.text(`${dataBR(p.vencimento)}  ${formatarMoeda(p.valor)}${p.paga ? '  (pago)' : ''}`, x + 10, y);
    });
    y += 8;
  }

  // Garantia e "Como cuidar", lado a lado
  const cuidados = (cfg?.cuidados ?? '')
    .split('\n')
    .map((t) => t.trim())
    .filter(Boolean);
  if (cfg?.politica_troca || cuidados.length) {
    y += 2;
    pdf.setDrawColor(...LINHA);
    pdf.line(M, y, L - M, y);
    y += 7;
    const duasColunas = !!cfg?.politica_troca && cuidados.length > 0;
    const largCol = duasColunas ? (L - 2 * M - 10) / 2 : L - 2 * M;
    const titulo = (texto: string, x: number) => {
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(12);
      pdf.setTextColor(...TINTA);
      pdf.text(texto, x, y);
    };
    let fimEsq = y;
    let fimDir = y;
    if (cfg?.politica_troca) {
      titulo('Garantia', M);
      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(8.5);
      pdf.setTextColor(...SUAVE);
      const linhas = pdf.splitTextToSize(cfg.politica_troca, largCol) as string[];
      pdf.text(linhas, M, y + 5.5);
      fimEsq = y + 5.5 + linhas.length * 3.8;
    }
    if (cuidados.length) {
      const x = duasColunas ? M + largCol + 10 : M;
      const yTitulo = duasColunas ? y : fimEsq + 6;
      const yAntes = y;
      y = yTitulo;
      titulo('Como cuidar', x);
      y = yAntes;
      let yc = yTitulo + 5.5;
      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(8.5);
      pdf.setTextColor(...SUAVE);
      for (const item of cuidados) {
        const linhas = pdf.splitTextToSize(item, largCol - 4) as string[];
        pdf.text('•', x, yc);
        pdf.text(linhas, x + 3.5, yc);
        yc += linhas.length * 3.8 + 1.2;
      }
      fimDir = yc;
    }
    y = Math.max(fimEsq, fimDir) + 4;
  }

  // Assinatura
  if (v.assinatura) {
    y = Math.max(y + 4, A - 62);
    pdf.addImage(v.assinatura, 'PNG', L / 2 - 35, y, 70, 23, 'assinatura', 'FAST');
    y += 24;
    pdf.setDrawColor(...TINTA);
    pdf.line(L / 2 - 40, y, L / 2 + 40, y);
    pdf.setFontSize(8.5);
    pdf.setTextColor(...SUAVE);
    pdf.text(v.cliente?.nome ?? 'Cliente', L / 2, y + 4, { align: 'center' });
  }

  pdf.setFontSize(8);
  pdf.setTextColor(...SUAVE);
  pdf.text('Documento sem valor fiscal.', L / 2, A - 20, { align: 'center' });
  rodape(pdf, cfg);
  return pdf.output('blob');
}

// ---------------------------------------------------------------------
// Notas promissórias (uma por parcela em aberto)
// ---------------------------------------------------------------------
export async function gerarPromissorias(v: VendaLocal, cfg: ConfigLocal | undefined): Promise<Blob> {
  const pdf = new jsPDF({ unit: 'mm', format: 'a4', compress: true });
  const L = pdf.internal.pageSize.getWidth();
  const M = 12;
  const ALT = 93; // três por folha
  const abertas = v.parcelas.filter((p) => !p.paga);
  const credor = cfg?.nome_vendedora || cfg?.nome_loja || 'Minha Loja';
  const docCredor = cpfFormatado(cfg?.documento);
  const praca = cfg?.cidade || '______________________';
  const emissao = v.data.slice(0, 10);
  const c = v.cliente;

  abertas.forEach((p, k) => {
    if (k > 0 && k % 3 === 0) pdf.addPage();
    const y0 = 6 + (k % 3) * (ALT + 4);
    const larg = L - 2 * M;

    pdf.setDrawColor(...TINTA);
    pdf.setLineWidth(0.4);
    pdf.rect(M, y0, larg, ALT);
    pdf.setFillColor(204, 236, 232);
    pdf.rect(M, y0, larg, 13, 'F');
    pdf.rect(M, y0, larg, 13);

    pdf.setTextColor(...TINTA);
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(15);
    pdf.text('NOTA PROMISSÓRIA', M + 4, y0 + 8.8);
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(9);
    pdf.text(`Nº ${p.numero}/${p.total_parcelas} · ${rotuloVenda(v)}`, M + 72, y0 + 8.5);
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(10);
    pdf.text(`Vencimento: ${dataBR(p.vencimento)}`, M + larg - 4, y0 + 5.8, { align: 'right' });
    pdf.text(`Valor: ${formatarMoeda(p.valor)}`, M + larg - 4, y0 + 10.6, { align: 'right' });

    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(10);
    const texto =
      `Ao(s) ${dataPorExtenso(p.vencimento)}, pagarei por esta única via de NOTA PROMISSÓRIA a ` +
      `${credor}${docCredor ? `, CPF/CNPJ ${docCredor}` : ''}, ou à sua ordem, a quantia de ` +
      `${valorPorExtenso(p.valor)} (${formatarMoeda(p.valor)}), em moeda corrente deste país. ` +
      `Pagável em ${praca}.` +
      ((p.multa_percentual ?? 0) > 0 || (p.juros_mes_percentual ?? 0) > 0
        ? ` Em caso de atraso, multa de ${(p.multa_percentual ?? 0).toLocaleString('pt-BR')}% e juros de ` +
          `${(p.juros_mes_percentual ?? 0).toLocaleString('pt-BR')}% ao mês, proporcionais aos dias de atraso.`
        : '');
    const linhas = pdf.splitTextToSize(texto, larg - 8) as string[];
    pdf.text(linhas, M + 4, y0 + 20);
    let y = y0 + 20 + linhas.length * 4.6 + 3;

    pdf.setFontSize(9);
    const campo = (rotulo: string, valor: string, x: number, largura: number) => {
      pdf.setTextColor(...SUAVE);
      pdf.text(rotulo, x, y);
      pdf.setTextColor(...TINTA);
      pdf.text(valor || '', x + pdf.getTextWidth(rotulo) + 2, y);
      pdf.setDrawColor(...LINHA);
      pdf.line(x + pdf.getTextWidth(rotulo) + 1, y + 1, x + largura, y + 1);
    };
    campo('Emitente:', c?.nome ?? '', M + 4, larg * 0.62);
    campo('CPF:', cpfFormatado(c?.cpf), M + 4 + larg * 0.64, larg * 0.34);
    y += 6.5;
    campo('Endereço:', enderecoCliente(v), M + 4, larg - 8);
    y += 6.5;
    campo('Emitida em:', `${cfg?.cidade ? `${cfg.cidade}, ` : ''}${dataPorExtenso(emissao)}`, M + 4, larg * 0.55);

    // Assinatura
    const xa = M + larg * 0.6;
    const ya = y0 + ALT - 8;
    if (v.assinatura) pdf.addImage(v.assinatura, 'PNG', xa + 4, ya - 21, 60, 20, 'assinatura', 'FAST');
    pdf.setDrawColor(...TINTA);
    pdf.line(xa, ya, M + larg - 4, ya);
    pdf.setFontSize(8);
    pdf.setTextColor(...SUAVE);
    pdf.text('Assinatura do(a) emitente', (xa + M + larg - 4) / 2, ya + 4, { align: 'center' });
  });

  return pdf.output('blob');
}

// ---------------------------------------------------------------------
// Recibo de pagamento (Receber)
// ---------------------------------------------------------------------
export async function gerarReciboPagamento(p: PagamentoLocal, cfg: ConfigLocal | undefined): Promise<Blob> {
  const pdf = new jsPDF({ unit: 'mm', format: 'a4', compress: true });
  const L = pdf.internal.pageSize.getWidth();
  const A = pdf.internal.pageSize.getHeight();
  const M = 14;
  await cabecalho(pdf, 'Recibo de pagamento', `Nº ${p.codigo} · ${dataHoraBR(p.data)}`, cfg?.nome_loja || undefined);

  let y = 46;
  pdf.setTextColor(...TINTA);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(10);
  pdf.text('Cliente', M, y);
  pdf.setFont('helvetica', 'normal');
  pdf.text(p.cliente.nome, M + 22, y);
  if (p.cliente.telefone) {
    pdf.setTextColor(...SUAVE);
    pdf.text(telefoneFormatado(p.cliente.telefone), L - M, y, { align: 'right' });
  }
  y += 12;

  // Valor recebido, em destaque
  pdf.setFillColor(246, 243, 238);
  pdf.roundedRect(M, y - 6, L - 2 * M, 22, 2, 2, 'F');
  pdf.setFontSize(9);
  pdf.setTextColor(...SUAVE);
  pdf.text('VALOR RECEBIDO', M + 5, y);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(20);
  pdf.setTextColor(...TINTA);
  pdf.text(formatarMoeda(p.valor), M + 5, y + 10);
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(10);
  pdf.text(nomeFormaRecebimento(p.forma), L - M - 5, y + 2, { align: 'right' });
  const extras: string[] = [];
  if ((p.multa ?? 0) > 0 || (p.juros ?? 0) > 0)
    extras.push(`Inclui multa ${formatarMoeda(p.multa ?? 0)} e juros ${formatarMoeda(p.juros ?? 0)}`);
  if (p.desconto > 0) extras.push(`Desconto concedido: ${formatarMoeda(p.desconto)}`);
  if ((p.encargos_dispensados ?? 0) > 0) extras.push(`Multa e juros dispensados: ${formatarMoeda(p.encargos_dispensados ?? 0)}`);
  pdf.setFontSize(9);
  pdf.setTextColor(...SUAVE);
  extras.slice(0, 2).forEach((t, k) => pdf.text(t, L - M - 5, y + 8 + k * 5, { align: 'right' }));
  pdf.setFontSize(10);
  y += 22 + (extras.length > 2 ? 5 : 0);
  if (extras.length > 2) pdf.text(extras[2], L - M - 5, y - 8, { align: 'right' });
  pdf.setFontSize(9);
  pdf.setTextColor(...SUAVE);
  const extenso = pdf.splitTextToSize(`(${valorPorExtenso(p.valor)})`, L - 2 * M) as string[];
  pdf.text(extenso, M, y);
  y += 5 * extenso.length + 6;

  // Parcelas abatidas
  pdf.setFillColor(246, 243, 238);
  pdf.rect(M, y - 5, L - 2 * M, 8, 'F');
  pdf.setFontSize(8.5);
  pdf.setTextColor(...SUAVE);
  pdf.text('PARCELA', M + 2, y);
  pdf.text('SALDO ANTES', L - M - 75, y, { align: 'right' });
  pdf.text('PAGO', L - M - 40, y, { align: 'right' });
  pdf.text('FALTA', L - M - 2, y, { align: 'right' });
  y += 8;
  pdf.setFontSize(10);
  for (const i of p.itens) {
    if (y > A - 50) {
      rodape(pdf, cfg);
      pdf.addPage();
      y = 20;
    }
    const falta = Math.max(0, Math.round((i.saldo_antes - i.valor - i.desconto) * 100) / 100);
    pdf.setTextColor(...TINTA);
    pdf.text(i.rotulo, M + 2, y);
    pdf.text(formatarMoeda(i.saldo_antes), L - M - 75, y, { align: 'right' });
    pdf.text(formatarMoeda(i.valor) + (i.desconto > 0 ? ' *' : ''), L - M - 40, y, { align: 'right' });
    pdf.setFont('helvetica', falta > 0 ? 'normal' : 'bold');
    pdf.text(falta > 0 ? formatarMoeda(falta) : 'Quitada', L - M - 2, y, { align: 'right' });
    pdf.setFont('helvetica', 'normal');
    const enc = (i.multa ?? 0) + (i.juros ?? 0);
    if (enc > 0) {
      y += 4.5;
      pdf.setFontSize(8.5);
      pdf.setTextColor(...SUAVE);
      pdf.text(
        `+ multa ${formatarMoeda(i.multa ?? 0)} e juros ${formatarMoeda(i.juros ?? 0)}` +
          (i.dias_atraso ? ` (${i.dias_atraso} dia${i.dias_atraso > 1 ? 's' : ''} de atraso)` : ''),
        M + 6,
        y,
      );
      pdf.setFontSize(10);
    }
    y += 4;
    pdf.setDrawColor(...LINHA);
    pdf.line(M, y, L - M, y);
    y += 6;
  }
  if (p.desconto > 0) {
    pdf.setFontSize(8.5);
    pdf.setTextColor(...SUAVE);
    pdf.text('* parcela com desconto na quitação', M + 2, y);
    y += 6;
  }

  y += 4;
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(14);
  pdf.setTextColor(...TINTA);
  pdf.text(p.saldo_restante > 0.004 ? 'Saldo em aberto' : 'Tudo quitado', L - M - 45, y, { align: 'right' });
  pdf.text(formatarMoeda(p.saldo_restante), L - M - 2, y, { align: 'right' });
  y += 10;

  if (p.observacoes) {
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(9);
    pdf.setTextColor(...SUAVE);
    pdf.text(pdf.splitTextToSize(`Obs.: ${p.observacoes}`, L - 2 * M) as string[], M, y);
  }

  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(8);
  pdf.setTextColor(...SUAVE);
  pdf.text('Documento sem valor fiscal', L / 2, A - 22, { align: 'center' });
  rodape(pdf, cfg);
  return pdf.output('blob');
}

// ---------------------------------------------------------------------
// Compartilhar / baixar
// ---------------------------------------------------------------------
/** Abre a folha de compartilhar do celular (WhatsApp, impressora...) ou baixa o arquivo no PC. */
export async function compartilharArquivo(blob: Blob, nome: string): Promise<void> {
  const arquivo = new File([blob], nome, { type: 'application/pdf' });
  if (navigator.canShare?.({ files: [arquivo] })) {
    try {
      await navigator.share({ files: [arquivo], title: nome });
      return;
    } catch (e) {
      if ((e as Error).name === 'AbortError') return; // ela fechou a folha
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = nome;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
