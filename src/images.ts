// Pictures in documents. A document says image:<id>. The bytes are in the same Durable Object, see store.ts.
export const IMAGE_REF = /\bimage:([0-9a-f]{20})\b/g;
export const MAX_IMAGE = 10_000_000;
/** All pictures of one document together. */
export const MAX_IMAGES = 200_000_000;

/** What the bytes say they are, whatever the sender says. No SVG: opened by itself it could run scripts. */
export function imageType(bytes: Uint8Array): string | null {
  const at = (from: number, text: string) => [...text].every((c, i) => bytes[from + i] === c.charCodeAt(0));
  if (at(0, "\x89PNG\r\n\x1a\n")) return "image/png";
  if (at(0, "\xff\xd8\xff")) return "image/jpeg";
  if (at(0, "GIF87a") || at(0, "GIF89a")) return "image/gif";
  if (at(0, "RIFF") && at(8, "WEBP")) return "image/webp";
  if (at(4, "ftypavif") || at(4, "ftypavis")) return "image/avif";
  return null;
}
