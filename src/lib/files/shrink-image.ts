/**
 * Shrinks a photo IN THE BROWSER before it is uploaded. Phone cameras make 5–15 MB pictures, and
 * the hosting refuses uploads above ~4.5 MB before they reach the server (which shrinks them
 * again to 1600 px anyway). PDFs and anything the browser can't read are sent unchanged.
 */
export const UPLOAD_LIMIT_BYTES = 4 * 1024 * 1024;

export async function shrinkForUpload(file: File, maxPx = 2000, quality = 0.85): Promise<File> {
  if (!file.type.startsWith("image/") || typeof createImageBitmap !== "function") return file;
  let bitmap: ImageBitmap;
  try {
    // "from-image": phone photos come out the right way up.
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    return file; // e.g. HEIC on a browser that can't read it: let the server try
  }
  const scale = Math.min(1, maxPx / Math.max(bitmap.width, bitmap.height));
  // Already small: keep the original.
  if (scale === 1 && file.size <= UPLOAD_LIMIT_BYTES && file.type === "image/jpeg") {
    bitmap.close();
    return file;
  }
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    bitmap.close();
    return file;
  }
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, "image/jpeg", quality));
  if (!blob || (blob.size >= file.size && file.size <= UPLOAD_LIMIT_BYTES)) return file;
  const name = file.name.replace(/\.[^.]+$/, "") + ".jpg";
  return new File([blob], name, { type: "image/jpeg", lastModified: file.lastModified });
}
