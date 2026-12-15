// Small, careful fetching for the Home widgets: web addresses only, a time limit and a size limit.

export async function fetchText(url: string, opts: { timeoutMs?: number; maxBytes?: number; accept?: string } = {}): Promise<string> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`"${url}" is not a web address.`);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new Error("Only web addresses (http or https) can be used.");
  const res = await fetch(parsed, { signal: AbortSignal.timeout(opts.timeoutMs ?? 12_000), redirect: "follow", headers: { accept: opts.accept ?? "*/*", "user-agent": "LifeHub (desktop app)" } });
  if (!res.ok) throw new Error(`${parsed.host} answered with an error (${res.status}).`);
  const max = opts.maxBytes ?? 3 * 1024 * 1024;
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel();
      throw new Error(`${parsed.host} sent too much data.`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** A friendlier message for the usual ways a request fails. */
export function netProblem(e: unknown, what: string): string {
  const err = e as Error & { cause?: { code?: string } };
  if (err?.name === "TimeoutError" || err?.name === "AbortError") return `${what} took too long to answer.`;
  if (err?.message === "fetch failed") return `Couldn't reach ${what}. Check your internet connection.`;
  return String(err?.message ?? e);
}
