export interface Categoria {
  id: string;
  nome: string;
  ordem: number;
  ativo: boolean;
}

export interface Fornecedor {
  id: string;
  nome: string;
  ativo: boolean;
}

export interface Colecao {
  id: string;
  nome: string;
  ativo: boolean;
}

export interface FotoPeca {
  id: string;
  peca_id: string;
  caminho: string;
  caminho_mini: string;
  ordem: number;
  principal: boolean;
}

export interface Peca {
  id: string;
  codigo: string;
  descricao: string;
  categoria_id: string | null;
  fornecedor_id: string | null;
  custo: number;
  preco: number;
  preco_promocional: number | null;
  estoque: number;
  novidade: boolean;
  data_entrada: string;
  observacoes: string | null;
  ativo: boolean;
}

/** Linha da listagem de peças (com categoria e fotos embutidas). */
export interface PecaLista {
  id: string;
  codigo: string;
  descricao: string;
  preco: number;
  preco_promocional: number | null;
  estoque: number;
  novidade: boolean;
  ativo: boolean;
  categoria: { nome: string } | null;
  fotos_peca: Pick<FotoPeca, 'caminho_mini' | 'principal' | 'ordem'>[];
}
