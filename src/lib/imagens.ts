/**
 * Comprime a foto no próprio aparelho antes de enviar:
 * uma versão grande (catálogo) e uma miniatura (listas e celular).
 * Assim cada foto fica com ~150–300 KB e o plano gratuito do Supabase rende milhares de fotos.
 */
export interface FotoComprimida {
  grande: Blob;
  mini: Blob;
}

const LADO_GRANDE = 1600;
const LADO_MINI = 400;

async function carregar(arquivo: File): Promise<ImageBitmap | HTMLImageElement> {
  try {
    return await createImageBitmap(arquivo, { imageOrientation: 'from-image' });
  } catch {
    // Alguns navegadores não decodificam certos formatos via createImageBitmap.
    const url = URL.createObjectURL(arquivo);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      return img;
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}

function redimensionar(img: ImageBitmap | HTMLImageElement, lado: number, qualidade: number): Promise<Blob> {
  const largura = 'naturalWidth' in img ? img.naturalWidth : img.width;
  const altura = 'naturalHeight' in img ? img.naturalHeight : img.height;
  const escala = Math.min(1, lado / Math.max(largura, altura));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(largura * escala);
  canvas.height = Math.round(altura * escala);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Não foi possível processar a imagem.');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Falha ao comprimir a imagem.'))), 'image/jpeg', qualidade),
  );
}

export async function comprimirFoto(arquivo: File): Promise<FotoComprimida> {
  const img = await carregar(arquivo);
  const [grande, mini] = await Promise.all([redimensionar(img, LADO_GRANDE, 0.82), redimensionar(img, LADO_MINI, 0.78)]);
  if ('close' in img) img.close();
  return { grande, mini };
}
