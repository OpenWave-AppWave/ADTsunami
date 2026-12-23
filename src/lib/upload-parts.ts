type Answer = { ok: true; id?: string; chunkBytes?: number; received?: number } | { ok: false; error: string };

/** One request with upload progress (fetch has none); resolves to the JSON answer or a network/status code. */
function send(method: "POST" | "PUT", url: string, body: Blob | string | null, onProgress: (loaded: number) => void, signal?: AbortSignal): Promise<Answer> {
  const { promise, resolve } = Promise.withResolvers<Answer>();
  const xhr = new XMLHttpRequest();
  xhr.open(method, url);
  if (body !== null) xhr.setRequestHeader("Content-Type", typeof body === "string" ? "application/json" : "application/octet-stream");
  xhr.upload.onprogress = (e) => onProgress(e.loaded);
  xhr.onload = () => {
    try {
      resolve(JSON.parse(xhr.responseText) as Answer);
    } catch {
      resolve({ ok: false, error: `http_${xhr.status}` });
    }
  };
  xhr.onerror = () => resolve({ ok: false, error: "network" });
  xhr.onabort = () => resolve({ ok: false, error: "cancelled" });
  signal?.addEventListener("abort", () => xhr.abort());
  if (signal?.aborted) return Promise.resolve({ ok: false, error: "cancelled" });
  xhr.send(body);
  return promise;
}

/**
 * Sends a large file in parts, each a short request, so that it passes proxies and timeouts; a dropped part goes once
 * more. `open` answers the id and the part size, the parts go to `<parts>/<id>?offset=N`. `onProgress`: the share sent.
 * A cancelled one answers `cancelled`, with the id when the server knows of it.
 */
export async function uploadInParts(file: File, { open, parts, onProgress, signal }: { open: { url: string; body: string | null }; parts: string; onProgress: (share: number) => void; signal?: AbortSignal }): Promise<{ ok: true; id: string } | { ok: false; error: string; id?: string }> {
  const started = await send("POST", open.url, open.body, () => {}, signal);
  if (!started.ok || !started.id || !started.chunkBytes) return { ok: false, error: started.ok ? "invalid" : started.error };
  const { id, chunkBytes } = started;
  let offset = 0;
  let retried = false;
  while (offset < file.size) {
    const from = offset;
    const part = await send("PUT", `${parts}/${id}?offset=${from}`, file.slice(from, Math.min(from + chunkBytes, file.size)), (loaded) => onProgress((from + loaded) / file.size), signal);
    if (part.ok && part.received !== undefined) {
      offset = part.received;
      retried = false;
    } else if (!part.ok && ["network", "upload_interrupted"].includes(part.error) && !retried) retried = true;
    else return { ok: false, error: part.ok ? "invalid" : part.error, id };
  }
  return { ok: true, id };
}
