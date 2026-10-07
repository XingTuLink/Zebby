export const AVATAR_TARGET = 256

/**
 * 读取图片 → 居中正方裁剪 → 缩放到 256×256 → PNG。
 * 落库前在客户端统一尺寸，避免原图直传。
 */
export async function cropAvatar(file: File): Promise<Blob> {
  const bitmap = await loadImage(file)
  const side = Math.min(bitmap.width, bitmap.height)
  const canvas = document.createElement('canvas')
  canvas.width = AVATAR_TARGET
  canvas.height = AVATAR_TARGET
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('canvas-unavailable')
  ctx.drawImage(
    bitmap,
    (bitmap.width - side) / 2,
    (bitmap.height - side) / 2,
    side,
    side,
    0,
    0,
    AVATAR_TARGET,
    AVATAR_TARGET,
  )
  return await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob)
      else reject(new Error('canvas-export-failed'))
    }, 'image/png')
  })
}

async function loadImage(file: File): Promise<ImageBitmap | HTMLImageElement> {
  if ('createImageBitmap' in window) {
    try {
      return await createImageBitmap(file)
    } catch {
      // 落到 <img> 解码路径
    }
  }
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve()
      img.onerror = () => reject(new Error('image-decode-failed'))
      img.src = url
    })
    return img
  } finally {
    URL.revokeObjectURL(url)
  }
}
