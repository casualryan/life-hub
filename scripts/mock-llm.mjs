// A tiny stand-in for the real model service, used for automated tests and
// offline development. It speaks the same wire format (chat completions with
// tools, and embeddings) and follows simple rules instead of thinking.
import http from "node:http";

const SYNONYMS = { planet: "mars", martian: "mars", teleport: "teleported", transported: "teleported", novel: "story", book: "story" };

export function fakeEmbedding(text, dim = 64) {
  const v = new Array(dim).fill(0);
  for (let w of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    w = SYNONYMS[w] ?? w;
    if (w.length < 3) continue;
    let h = 2166136261;
    for (const ch of w) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
    v[Math.abs(h) % dim] += 1;
  }
  return v;
}

function reply(content, toolCalls) {
  return { choices: [{ message: { role: "assistant", content, ...(toolCalls ? { tool_calls: toolCalls } : {}) } }] };
}
const call = (name, args) => [{ id: "call_" + Math.random().toString(36).slice(2), type: "function", function: { name, arguments: JSON.stringify(args) } }];

export function fakeChat(body) {
  const msgs = body.messages;
  const last = msgs[msgs.length - 1];
  if (last.role === "tool") {
    const data = JSON.parse(last.content);
    if (data.saved) return reply(`Got it. I filed that under "${data.category}".`);
    if (data.results) {
      const mems = data.results.filter((r) => r.type === "memory");
      if (!data.results.length) return reply("I couldn't find anything about that in your memory.");
      const top = mems[0] ?? data.results[0];
      return reply(top.title ? `Here's what I have: "${top.title}" - ${top.content}` : `You said: "${top.text}"`);
    }
    return reply("Done.");
  }
  const text = last.content ?? "";
  if (/\b(what|which|find|recall|remember when|did i)\b/i.test(text)) return reply("", call("search_memory", { query: text }));
  if (/\bidea\b/i.test(text)) {
    const about = text.replace(/^.*?idea\s*(about|for|:)?\s*/i, "");
    return reply("", call("save_memory", { category: /story/i.test(text) ? "story idea" : "idea", title: about.slice(0, 60), content: about, tags: [] }));
  }
  return reply("Hello! Tell me something to remember, or ask me about something you told me before.");
}

export function startMockLlm(port = 0) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = raw ? JSON.parse(raw) : {};
      requests.push({ url: req.url, auth: req.headers.authorization, body });
      res.setHeader("content-type", "application/json");
      if (req.url === "/v1/chat/completions") return res.end(JSON.stringify(fakeChat(body)));
      if (req.url === "/v1/embeddings") {
        const input = Array.isArray(body.input) ? body.input : [body.input];
        return res.end(JSON.stringify({ data: input.map((t, index) => ({ index, embedding: fakeEmbedding(t) })) }));
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: { message: "not found" } }));
    });
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve({ server, requests, url: `http://127.0.0.1:${server.address().port}/v1` })));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { url } = await startMockLlm(Number(process.env.PORT ?? 8787));
  console.log("Mock model service running at", url);
}
