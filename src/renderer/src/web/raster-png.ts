/** Renders a decoded browser image source to a PNG blob for async clipboard writes. */
async function drawRasterToPng(
  source: CanvasImageSource,
  width: number,
  height: number,
): Promise<Blob> {
  const w = Math.round(width)
  const h = Math.round(height)
  if (w < 1 || h < 1) throw new Error('Could not decode image for clipboard')
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(w, h)
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Could not create canvas context for clipboard image')
    context.drawImage(source, 0, 0, w, h)
    return await canvas.convertToBlob({ type: 'image/png' })
  }
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Could not create canvas context for clipboard image')
    context.drawImage(source, 0, 0, w, h)
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((encoded) => {
        if (encoded) resolve(encoded)
        else reject(new Error('Could not encode image as PNG'))
      }, 'image/png')
    })
  }
  throw new Error('Could not convert image to PNG in this browser')
}

/** Converts a non-PNG raster image blob into `image/png` so `navigator.clipboard.write` accepts it. */
export async function rasterBlobToPng(blob: Blob): Promise<Blob> {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(blob)
    try {
      return await drawRasterToPng(bitmap, bitmap.width, bitmap.height)
    } finally {
      bitmap.close?.()
    }
  }
  if (typeof Image !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const url = URL.createObjectURL(blob)
    try {
      const image = new Image()
      image.crossOrigin = 'anonymous'
      image.src = url
      await image.decode()
      return await drawRasterToPng(image, image.naturalWidth, image.naturalHeight)
    } finally {
      URL.revokeObjectURL(url)
    }
  }
  throw new Error('Could not decode image for clipboard in this browser')
}
