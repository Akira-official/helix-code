/** Minimal, allocation-light SSE reader over a fetch Response body. */
export async function* sseLines(res: Response, signal?: AbortSignal): AsyncGenerator<{ event?: string; data: string }> {
  if (!res.body) throw new Error("no response body");
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  try {
    while (true) {
      if (signal?.aborted) return;
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });

      // Providers disagree on the record separator: Anthropic and OpenAI send
      // "\n\n", Google sends "\r\n\r\n". Splitting on only one of them silently
      // yields an empty stream, so find whichever comes first.
      while (true) {
        let idx = -1;
        let width = 0;
        for (const sep of ["\r\n\r\n", "\n\n", "\r\r"]) {
          const at = buf.indexOf(sep);
          if (at !== -1 && (idx === -1 || at < idx)) { idx = at; width = sep.length; }
        }
        if (idx === -1) break;

        const raw = buf.slice(0, idx);
        buf = buf.slice(idx + width);
        let event: string | undefined;
        const data: string[] = [];
        for (const line of raw.split(/\r\n|\n|\r/)) {
          if (line.startsWith("event:")) event = line.slice(6).trim();
          else if (line.startsWith("data:")) data.push(line.slice(5).trim());
        }
        if (data.length) yield { event, data: data.join("\n") };
      }
    }
  } finally {
    try { reader.releaseLock(); } catch { /* already released */ }
  }
}

/** Newline-delimited JSON (Ollama native, Gemini streamGenerateContent?alt=sse uses SSE instead). */
export async function* ndjson(res: Response): AsyncGenerator<any> {
  if (!res.body) throw new Error("no response body");
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) { try { yield JSON.parse(line); } catch { /* partial */ } }
    }
  }
}

export async function retrying<T>(fn: () => Promise<T>, opts: { tries?: number; signal?: AbortSignal } = {}): Promise<T> {
  const tries = opts.tries ?? 3;
  let lastErr: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (err: any) {
      lastErr = err;
      if (opts.signal?.aborted) throw err;
      const status = err?.status ?? 0;
      const retryable = status === 429 || status >= 500 || err?.name === "TypeError" || err?.code === "ECONNRESET";
      if (!retryable || i === tries - 1) throw err;
      const wait = Math.min(8000, 500 * 2 ** i) + Math.random() * 250;
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  throw lastErr;
}

export class HttpError extends Error {
  constructor(public status: number, message: string, public body?: string) {
    super(message);
  }
}

export async function assertOk(res: Response) {
  if (res.ok) return res;
  const body = await res.text().catch(() => "");
  let msg = `${res.status} ${res.statusText}`;
  try {
    const j = JSON.parse(body);
    msg = j?.error?.message || j?.message || j?.error || msg;
  } catch { if (body) msg = `${msg} — ${body.slice(0, 400)}`; }
  throw new HttpError(res.status, msg, body);
}
