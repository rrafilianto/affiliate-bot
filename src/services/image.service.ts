import sharp from 'sharp';

export interface PreparedProductImage {
  buffer: Buffer;
  width: number;
  height: number;
}

/**
 * Prepares an original product photo without screenshot cropping:
 * applies EXIF auto-orientation and normalizes to a crisp PNG up to 1080x1350.
 */
export async function prepareProductImage(rawBuffer: Buffer): Promise<PreparedProductImage> {
  const normalized = await sharp(rawBuffer)
    .rotate()
    .resize(1080, 1350, { fit: 'inside', withoutEnlargement: false })
    .png({ quality: 92 })
    .toBuffer();

  const meta = await sharp(normalized).metadata();
  return {
    buffer: normalized,
    width: meta.width ?? 1080,
    height: meta.height ?? 1080,
  };
}
