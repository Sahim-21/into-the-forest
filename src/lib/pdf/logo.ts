import type { Logo } from "@/lib/pdf/document";

/** The one thing needed to fetch a resort logo, so this can be tested with a fake. */
export interface LogoClient {
  storage: {
    from(bucket: string): {
      download(path: string): PromiseLike<{
        data: { arrayBuffer(): Promise<ArrayBuffer> } | null;
        error: { message: string } | null;
      }>;
    };
  };
}

/** What a logo file really is, from its first bytes (not its name): only PNG and JPEG can be drawn; anything else is "no logo". */
export function logoFormat(b: Uint8Array): "png" | "jpg" | null {
  if (
    b.length >= 8 &&
    b[0] === 0x89 &&
    b[1] === 0x50 &&
    b[2] === 0x4e &&
    b[3] === 0x47 &&
    b[4] === 0x0d &&
    b[5] === 0x0a &&
    b[6] === 0x1a &&
    b[7] === 0x0a
  )
    return "png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff)
    return "jpg";
  return null;
}

/** The resort logo, if it is really a PNG or JPEG (the PDF library cannot draw WEBP). Any problem simply means "no logo". */
export async function loadLogo(
  client: LogoClient,
  path: string | null,
): Promise<Logo | null> {
  if (!path || !/\.(png|jpe?g)$/i.test(path)) return null;
  try {
    const r = await client.storage.from("resort-logos").download(path);
    if (r.error || !r.data) return null;
    const data = Buffer.from(await r.data.arrayBuffer());
    if (data.length === 0 || data.length > 2 * 1024 * 1024) return null;
    const format = logoFormat(data);
    return format ? { data, format } : null;
  } catch {
    return null;
  }
}
