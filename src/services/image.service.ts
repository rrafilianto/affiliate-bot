import sharp from 'sharp';

export interface PreparedProductImage {
  buffer: Buffer;
  width: number;
  height: number;
  wasCroppedFromScreenshot: boolean;
}

/**
 * Detects whether an uploaded image looks like a tall mobile screenshot (e.g. Shopee product screen)
 * and crops out the mobile status bar + bottom Shopee UI to isolate the clean product photo.
 * If the image is already square/landscape/4:5 product photo, it preserves it cleanly.
 */
export async function prepareProductImage(
  rawBuffer: Buffer,
  options?: { forceScreenshotCrop?: boolean; forceNoCrop?: boolean },
): Promise<PreparedProductImage> {
  // Materialize EXIF rotation first so metadata width/height match the actual pixel grid
  const orientedBuffer = await sharp(rawBuffer).rotate().toBuffer();
  const meta = await sharp(orientedBuffer).metadata();
  const width = meta.width ?? 1080;
  const height = meta.height ?? 1080;
  const aspectRatio = height / Math.max(width, 1);

  // Typical mobile phone screenshots have height/width >= 1.65 (e.g. 16:9, 19.5:9, 20:9)
  const looksLikePhoneScreenshot = aspectRatio >= 1.65;
  const shouldCropScreenshot =
    options?.forceNoCrop ? false : (options?.forceScreenshotCrop ?? looksLikePhoneScreenshot);

  if (shouldCropScreenshot) {
    // Shopee mobile product page layout:
    // Top ~6-8% = phone status bar + floating back/cart icons
    // Immediately below = 1:1 square product image carousel (width x width)
    const topOffset = Math.min(Math.round(height * 0.085), Math.max(0, height - width));
    const cropHeight = Math.min(width, height - topOffset);

    const cropped = await sharp(orientedBuffer)
      .extract({
        left: 0,
        top: topOffset,
        width,
        height: cropHeight,
      })
      .resize(1080, 1080, { fit: 'cover', position: 'centre' })
      .png({ quality: 92 })
      .toBuffer();

    return {
      buffer: cropped,
      width: 1080,
      height: 1080,
      wasCroppedFromScreenshot: true,
    };
  }

  // Clean product photo: normalize to crisp PNG max 1080px without distorting aspect ratio
  const normalized = await sharp(orientedBuffer)
    .resize(1080, 1350, { fit: 'inside', withoutEnlargement: false })
    .png({ quality: 92 })
    .toBuffer();

  const outMeta = await sharp(normalized).metadata();
  return {
    buffer: normalized,
    width: outMeta.width ?? 1080,
    height: outMeta.height ?? 1080,
    wasCroppedFromScreenshot: false,
  };
}
