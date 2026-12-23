/** The whole body of an answer or a request; false once it passes `max` bytes (the rest is not read), null when the connection fails. */
export async function readCapped(response: Pick<Response, "headers" | "body">, max: number): Promise<Buffer | false | null> {
  if (Number(response.headers.get("content-length") ?? 0) > max) {
    await response.body?.cancel().catch(() => {});
    return false;
  }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        await reader.cancel();
        return false;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
  return Buffer.concat(chunks);
}
