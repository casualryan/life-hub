import { createHash, createVerify } from "node:crypto";
// A tiny stand-in for the real model service, used for automated tests and
// offline development. It speaks the same wire format (the Responses API with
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
    if (data.asked) return reply("");
    if (data.added && data.goal) return reply(`Goal set: ${data.goal.title} (${data.goal.progress}).`);
    if (data.logged && data.goal) return reply(`Logged. ${data.goal.progress}.`);
    if (data.goals) return data.goals.length && body.wantsLog ? reply("") : reply(`You have ${data.goals.length} goals: ${data.goals.map((g) => `${g.title}, ${g.state}`).join("; ")}.`);
    if (data.planner_needs_answers) return reply("The Planner asks:\n" + data.questions.map((q, i) => `${i + 1}. ${q}`).join("\n"));
    if (data.proposed) return reply(`## The plan\n\n1. Outline chapter 8 on Saturday.\n2. Write for an hour on Sunday at 10.\n\n## Why this way\n\nShort sessions, first step soon. ${data.so_far} suggestions.`);
    if (data.error) return reply("Problem: " + data.error);
    if (data.entries) {
      const pdfs = data.entries.filter((e) => e.name.toLowerCase().endsWith(".pdf"));
      if (!pdfs.length) return reply("I didn't find any PDF files there.");
      const sep = data.path.includes("\\") ? "\\" : "/";
      const target = data.path + sep + "Taxes";
      return reply("", call("propose_file_plan", { summary: "Put the PDF files into a Taxes folder", operations: [{ action: "create_folder", path: target }, ...pdfs.map((p) => ({ action: "move", path: p.path, destination: target }))] }));
    }
    if ((body.instructions ?? "").startsWith("You are the Editor") && typeof data.text === "string") return reply(`## In short\n\nA short scene, ${data.text.split(/\s+/).length} words long.\n\n## What to look at\n\n- The line "${data.text.slice(0, 24)}" could open with more punch.`);
    if (data.done && data.report_id) return reply(`The report is in: ${data.title}.`);
    if (data.kind === "scrivener" && !data.title) return reply("", call("read_file", { path: data.path, part: "manuscript" }));
    if (data.kind === "scrivener") return reply(`From your ${data.title.toLowerCase()}: ${data.text.replace(/\s+/g, " ").slice(0, 160)}`);
    if (data.started) return reply(`Started ${data.minutes} minutes of focus on ${data.project}. Go get it.`);
    if (data.started === false) return reply(data.problem);
    if (data.proposed) return reply(`Here's my plan (${data.steps} steps). It's waiting for your approval; nothing has changed yet.`);
    if (data.saved && data.category === "character") return reply("Saved Frank's sheet and recorded the chapter 7 level-up. He went from **level 1 to 3**, gaining +2 Intelligence and +2 Wisdom.");
    if (data.task || data.on_google_calendar) return reply(/Google Calendar is connected/.test(body.instructions ?? "") ? "Booked the dentist for Tuesday at 3:00 PM and set a reminder at 1:00 PM to get lunch." : "Google Calendar isn't connected, so I couldn't book it, but I set a reminder at 1:00 PM on Tuesday to get lunch.");
    if (data.added) return reply(`Added that to "${data.title}".`);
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
  const instructions = body.instructions ?? "";
  if (instructions.startsWith("You are the Advisor")) {
    const week = JSON.parse(text.slice(text.indexOf("The week:") + 9));
    return reply(`## This week\n\n- You saved ${week.memories.new_this_week.length} new memories.\n- Focus time: ${week.focus.total_minutes} minutes.\n\n## For next week\n\n- Book one 45 minute focus session on the Fox novel.`);
  }
  if (instructions.startsWith("You are the Planner") && body.tools?.some((t) => (t.name ?? t.function?.name) === "ask_user") && !(body.items ?? []).some((m) => m.role === "assistant")) return reply("", call("ask_user", { questions: ["How long should each writing session be?", "Saturday already has Dinner with Sam. Skip that evening?"] }));
  if (instructions.startsWith("You are the Planner") && /mornings/.test(text)) return reply("", [...call("propose_event", { title: "Write chapter 8 (morning)", start: "2027-01-10T07:00", end: "2027-01-10T08:00" })]);
  if (instructions.startsWith("You are the Planner")) return reply("", [...call("propose_task", { title: "Outline chapter 8", due: "2027-01-09" }), ...call("propose_event", { title: "Write chapter 8", start: "2027-01-10T10:00", end: "2027-01-10T11:00" }), ...call("propose_task", { title: "Buy index cards" })]);
  if (instructions.startsWith("You are the Editor")) {
    const path = /The piece to review is the file (.+?)(?: \(part ".*?"\))?\.\n/.exec(text + "\n")?.[1];
    return path ? reply("", call("read_file", { path })) : reply("## In short\n\nI could not tell which piece you meant.");
  }
  if (instructions.includes("daily briefing")) return reply("Good morning. You have been busy with story ideas; maybe give the Mars one another look.");
  if (instructions.includes("tidy-up routine")) {
    const ideas = JSON.parse(text.slice(text.indexOf("Memories:") + 9)).filter((m) => m.category.includes("idea")).map((m) => m.id).sort((a, b) => a - b);
    if (ideas.length < 2) return reply("Nothing to tidy.");
    return reply("", [
      ...call("propose_merge", { keep_id: ideas[0], merge_ids: ideas.slice(1), reason: "These look like the same idea." }),
      ...call("propose_link", { id: ideas[0], other_id: ideas[0], reason: "nonsense the app must ignore" }),
    ]);
  }
  if (/dentist/i.test(text)) {
    const d = new Date();
    d.setDate(d.getDate() + ((2 - d.getDay() + 7) % 7 || 7)); // the next Tuesday
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    return reply("", [
      ...(/Google Calendar is connected/.test(instructions) ? call("create_event", { title: "Dentist", start: `${day}T15:00` }) : []),
      ...call("add_task", { title: "Get lunch before the dentist", remind_at: `${day}T13:00` }),
    ]);
  }
  if (/remind/i.test(text) && /\bat \d+\b/.test(text)) {
    const hour = /\bat (\d+)\b/.exec(text)[1];
    return reply("", call("ask_user", { question: `Did you want ${hour}am or ${hour}pm?`, options: [`${hour}am`, `${hour}pm`] }));
  }
  if (/^\d+(am|pm)$/.test(text) || /^noon/.test(text)) return reply(`Understood: ${text}. Reminders aren't connected yet, so I can't schedule it.`);
  if (/- Stats -/.test(text)) {
    return reply("", call("save_memory", {
      category: "character", title: "Francis Parker King (Frank)", tags: ["frank", "occultist", "stats"],
      content: [
        "**Class:** Occultist (Rank 0) · **Specialization:** None · **Affinity:** None",
        "**Lifeforce:** Health, full · **Resource:** Mana, full",
        "",
        "### Chapter 7 level-up (after a big fight)",
        "",
        "| Stat | Before | After | Change |",
        "|---|---|---|---|",
        "| Level | 1 | **3** | +2 |",
        "| Intelligence | 5 | **7** | +2 |",
        "| Wisdom | 2 | **4** | +2 |",
        "",
        "### Current stats",
        "",
        "| Strength | Agility | Stamina | Endurance | Intelligence | Wisdom |",
        "|---|---|---|---|---|---|",
        "| 5 | 6 | 5 | 5 | 7 | 4 |",
      ].join("\n"),
    }));
  }
  const browsing = /browsing the folder (.+?)(?: and have selected .+?)?\. "This folder"/.exec(instructions)?.[1];
  const home = /The user's folders: .*?Home = (.+?)(?:;|\.\n|\.$)/m.exec(instructions)?.[1];
  if (/scrivener project/i.test(text) && home) return reply("", call("read_file", { path: home + (home.includes("\\") ? "\\" : "/") + ["Stories", "Rock Hero.scriv"].join(home.includes("\\") ? "\\" : "/") }));
  if (/^my answers: /i.test(text)) return reply("", call("ask_staff", { staff: "planner", request: text.replace(/^my answers: /i, "") }));
  if (/^goal: write (\d+) hours a week/i.test(text)) return reply("", call("add_goal", { title: text.replace(/^goal: /i, ""), kind: "habit", measure: "focus", target: Number(/(\d+)/.exec(text)[1]), period: "week" }));
  if (/^how are my goals/i.test(text)) return reply("", call("list_goals", {}));
  if (/^remind me every monday/i.test(text)) return reply("", call("add_task", { title: "Take the bins out", remind_at: "2027-01-04T09:00", repeat: "weekly" }));
  if (/^plan /i.test(text)) return reply("", call("ask_staff", { staff: "planner", request: text.replace(/^plan /i, "") }));
  if (/^research /i.test(text)) return reply("", call("ask_staff", { staff: "researcher", request: text.replace(/^research /i, "") }));
  if (/how was my week/i.test(text)) return reply("", call("ask_staff", { staff: "advisor", request: "Review my week" }));
  const focusAsk = /focus (?:session )?on (?:the |my )?(.+?)(?: for (\d+) minutes?)?$/i.exec(text.trim());
  if (focusAsk) return reply("", call("start_focus", { project: focusAsk[1], ...(focusAsk[2] ? { minutes: Number(focusAsk[2]) } : {}) }));
  if (/\bpdfs?\b/i.test(text) && browsing) return reply("", call("list_folder", { path: browsing }));
  const openProject = /They have this project open \(id (\d+)\)/.exec(instructions)?.[1];
  const relatedId = /"id":(\d+),"type":"memory"/.exec(body.instructions ?? "")?.[1];
  if (/\b(also|add that|more on)\b/i.test(text) && relatedId) return reply("", call("add_to_memory", { id: Number(relatedId), note: text }));
  if (/\b(what|which|find|recall|remember when|did i)\b/i.test(text)) return reply("", call("search_memory", { query: text }));
  if (/\bidea\b/i.test(text)) {
    const about = text.replace(/^.*?idea\s*(about|for|:)?\s*/i, "");
    return reply("", call("save_memory", { category: /story/i.test(text) ? "story idea" : "idea", title: about.slice(0, 60), content: about, tags: [], ...(openProject ? { link_to: [Number(openProject)] } : {}) }));
  }
  return reply("Hello! Tell me something to remember, or ask me about something you told me before.");
}

// The Responses wire format, answered with the same rules as fakeChat.
export function fakeResponses(body, res) {
  const fail = (message) => { res.statusCode = 400; return { error: { message } }; };
  const items = body.input;
  if (!Array.isArray(items) || !items.length) return fail("input must be a non-empty array");
  for (const t of body.tools ?? []) if (t.type !== "web_search" && (t.type !== "function" || !t.name || t.function)) return fail("bad tool definition");
  if ((body.instructions ?? "").startsWith("You are the Researcher")) {
    if (!(body.tools ?? []).some((t) => t.type === "web_search")) return fail("the researcher must be given web search");
    const asked = /Look into this: ([\s\S]*)$/.exec(items.at(-1).content ?? "")?.[1] ?? "";
    return { output: [{ type: "web_search_call", id: "ws_1", status: "completed" }, { type: "message", role: "assistant", content: [{ type: "output_text", text: `## In short\n\nAbout "${asked}": lighthouses use a lamp and a lens.\n\n## What I found\n\n- Fresnel lenses focus the light ([Lighthouse Society](https://lighthouse.example/fresnel)).`, annotations: [{ type: "url_citation", url: "https://lighthouse.example/fresnel", title: "Fresnel lenses" }, { type: "url_citation", url: "https://history.example/lamps", title: "Lamp history" }] }] }] };
  }
  const last = items[items.length - 1];
  let asChat;
  if (last.type === "function_call_output") {
    const callAt = items.findIndex((i) => i.type === "function_call" && i.call_id === last.call_id);
    if (callAt < 0) return fail(`No tool call found for function call output with call_id ${last.call_id}.`);
    let before = callAt - 1;
    while (items[before]?.type === "function_call") before--; // several calls can follow one reasoning item
    if (items[callAt].id && items[before]?.type !== "reasoning") return fail(`Item '${items[callAt].id}' of type 'function_call' was provided without its required 'reasoning' item.`);
    asChat = { role: "tool", content: last.output };
  } else if (last.role === "user") asChat = last;
  else return fail("last input item must be a user message or a function_call_output");
  const msg = fakeChat({ messages: [asChat], instructions: body.instructions, tools: body.tools, items }).choices[0].message;
  if (msg.tool_calls) {
    return {
      output: [
        { type: "reasoning", id: "rs_" + msg.tool_calls[0].id, summary: [] },
        ...msg.tool_calls.map((c) => ({ type: "function_call", id: "fc_" + c.id, call_id: c.id, name: c.function.name, arguments: c.function.arguments })),
      ],
    };
  }
  return { output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: msg.content }] }] };
}

/** Stand-in for Google sign-in and the Calendar API. */
function fakeGoogle(req, res, g) {
  const url = new URL(req.url, "http://x");
  const json = (status, body) => { res.statusCode = status; res.setHeader("content-type", "application/json"); res.end(body === undefined ? "" : JSON.stringify(body)); };
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    if (url.pathname === "/google/auth") {
      // The consent page: "the user clicks Allow" and Google sends the browser back to the app.
      const q = url.searchParams;
      if (q.get("response_type") !== "code" || q.get("code_challenge_method") !== "S256" || q.get("access_type") !== "offline" || !/calendar\.events$/.test(q.get("scope") ?? "") || !/^http:\/\/127\.0\.0\.1:\d+$/.test(q.get("redirect_uri") ?? "")) return json(400, { error: "bad_request" });
      const code = "code-" + (g.challenges.size + 1);
      g.challenges.set(code, { challenge: q.get("code_challenge"), redirect: q.get("redirect_uri"), client: q.get("client_id") });
      res.statusCode = 302;
      res.setHeader("location", `${q.get("redirect_uri")}/?code=${code}&state=${q.get("state")}`);
      return res.end();
    }
    if (url.pathname === "/google/token") {
      const f = new URLSearchParams(raw);
      g.tokenRequests.push(Object.fromEntries(f));
      if (f.get("grant_type") === "urn:ietf:params:oauth:grant-type:jwt-bearer") {
        // A service account proves itself with a statement signed by its private key.
        const [h, c, sig] = (f.get("assertion") ?? "").split(".");
        const claims = JSON.parse(Buffer.from(c ?? "", "base64url").toString() || "{}");
        const now = Date.now() / 1000;
        const good = g.service && claims.iss === g.service.email && /calendar\.events$/.test(claims.scope ?? "") && claims.aud === `http://${req.headers.host}/google/token` && claims.exp > now && claims.exp - claims.iat <= 3600 &&
          createVerify("RSA-SHA256").update(`${h}.${c}`).verify(g.service.publicKey, Buffer.from(sig ?? "", "base64url"));
        if (!good) return json(400, { error: "invalid_grant" });
        const access_token = "sa-" + (g.serviceTokens.size + 1);
        g.serviceTokens.add(access_token);
        return json(200, { access_token, expires_in: 3600, token_type: "Bearer" });
      }
      if (f.get("client_id") !== "test-client.apps.googleusercontent.com" || f.get("client_secret") !== "test-secret") return json(401, { error: "invalid_client" });
      const issue = (extra) => { const access_token = "at-" + (g.accessTokens.size + 1); g.accessTokens.add(access_token); return json(200, { access_token, expires_in: 3600, token_type: "Bearer", ...extra }); };
      if (f.get("grant_type") === "authorization_code") {
        const c = g.challenges.get(f.get("code"));
        const hashed = createHash("sha256").update(f.get("code_verifier") ?? "").digest("base64url");
        if (!c || c.challenge !== hashed || c.redirect !== f.get("redirect_uri")) return json(400, { error: "invalid_grant" });
        g.challenges.delete(f.get("code"));
        return issue({ refresh_token: g.refreshToken });
      }
      if (f.get("grant_type") === "refresh_token") return f.get("refresh_token") === g.refreshToken ? issue({}) : json(400, { error: "invalid_grant" });
      return json(400, { error: "unsupported_grant_type" });
    }
    const m = /^\/google\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([^/]+))?$/.exec(url.pathname);
    if (!m) return json(404, { error: { message: "not found" } });
    const bearer = (req.headers.authorization ?? "").replace("Bearer ", "");
    const calendarId = decodeURIComponent(m[1]);
    if (g.serviceTokens.has(bearer)) {
      // A robot account only reaches a calendar that was shared with it, and only changes it with the right permission.
      if (!g.service.sharedCalendar || calendarId !== g.service.sharedCalendar) return json(404, { error: { message: "Not Found" } });
      if (req.method !== "GET" && g.service.readOnly) return json(403, { error: { message: "You need to have writer access to this calendar." } });
    } else if (!g.accessTokens.has(bearer)) return json(401, { error: { message: "Invalid Credentials" } });
    else if (calendarId !== "primary") return json(404, { error: { message: "Not Found" } });
    const id = m[2] && decodeURIComponent(m[2]);
    const at = g.events.findIndex((e) => e.id === id);
    const instant = (t) => (t.date ? Date.parse(t.date + "T00:00:00Z") : Date.parse(t.dateTime));
    if (!id && req.method === "GET") {
      const [min, max] = [Date.parse(url.searchParams.get("timeMin")), Date.parse(url.searchParams.get("timeMax"))];
      if (!url.searchParams.has("timeMin")) return json(200, { items: g.events.slice(0, Number(url.searchParams.get("maxResults")) || 250) });
      if (url.searchParams.get("singleEvents") !== "true" || Number.isNaN(min) || Number.isNaN(max)) return json(400, { error: { message: "bad query" } });
      return json(200, { items: g.events.filter((e) => instant(e.end) > min && instant(e.start) < max).sort((a, b) => instant(a.start) - instant(b.start)) });
    }
    if (!id && req.method === "POST") {
      const body = JSON.parse(raw);
      if (!body.start || !body.end || !(body.start.date || (body.start.dateTime && body.start.timeZone))) return json(400, { error: { message: "Missing or malformed start/end" } });
      const event = { id: "ev" + g.nextId++, status: "confirmed", htmlLink: "https://calendar.google.com/event?eid=x", ...body };
      g.events.push(event);
      return json(200, event);
    }
    if (at < 0) return json(404, { error: { message: "Not Found" } });
    if (req.method === "GET") return json(200, g.events[at]);
    if (req.method === "PATCH") return json(200, Object.assign(g.events[at], JSON.parse(raw)));
    if (req.method === "DELETE") { g.events.splice(at, 1); return json(204); }
    json(405, { error: { message: "method" } });
  });
}

export function startMockLlm(port = 0) {
  const requests = [];
  const state = { release: null, google: { events: [], nextId: 1, challenges: new Map(), accessTokens: new Set(), serviceTokens: new Set(), service: null, refreshToken: "rt-1", tokenRequests: [] } };
  const installer = Buffer.from("MZ stand-in installer " + "x".repeat(5000));
  const hits = [];
  const agents = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url);
    if (req.url.startsWith("/google/")) return fakeGoogle(req, res, state.google);
    // Stand-in for GitHub releases, so the updater can be tested.
    if (req.url === "/repos/casualryan/life-hub/releases/latest") {
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify(state.release ?? { tag_name: "v9.9.9", assets: [{ name: "Life.Hub.Setup.9.9.9.exe", browser_download_url: `http://${req.headers.host}/download/setup.exe`, size: installer.length, digest: "sha256:" + createHash("sha256").update(installer).digest("hex") }] }));
    }
    if (req.url === "/download/setup.exe") return res.end(installer);
    // Stand-ins for the weather service and a news feed, for the Home widgets.
    if (req.url.startsWith("/weather/geocode")) return res.end(JSON.stringify({ results: [{ name: "Portland", admin1: "Oregon", country: "United States", latitude: 45.52, longitude: -122.68 }, { name: "Portland", admin1: "Maine", country: "United States", latitude: 43.66, longitude: -70.26 }] }));
    if (req.url.startsWith("/weather/forecast")) {
      const days = [0, 1, 2, 3, 4].map((n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10));
      return res.end(JSON.stringify({ current: { temperature_2m: 41.6, apparent_temperature: 36.2, weather_code: 61, wind_speed_10m: 8.4, is_day: 1 }, daily: { time: days, weather_code: [61, 3, 0, 2, 71], temperature_2m_max: [44, 47, 51, 49, 33], temperature_2m_min: [35, 37, 39, 36, 25], precipitation_probability_max: [80, 20, 5, 10, 60] } }));
    }
    // The feed is served under two names so a test can add it under two topics; its stories link back here.
    if (req.url === "/feed.xml" || req.url === "/games.xml") {
      const at = `http://${req.headers.host}`;
      const stories = req.url === "/games.xml" ? [["New chess engine beats old chess engine", "chess", 1800_000]] : [["Quarry reopens after 10 years", "quarry", 3_600_000], ["Council votes on rock tax", "tax", 7_200_000]];
      return res.end(`<?xml version="1.0"?><rss version="2.0"><channel><title>${req.url === "/games.xml" ? "Game Gazette" : "Quarry Town Gazette"}</title>${stories.map(([t, slug, ago]) => `<item><title>${t}</title><link>${at}/article/${slug}</link><pubDate>${new Date(Date.now() - ago).toUTCString()}</pubDate></item>`).join("")}</channel></rss>`);
    }
    if (req.url === "/adlist.txt") return res.end("/ads/banner-ad.js\n##.ad-box\n");
    if (req.url === "/ads/banner-ad.js") { res.setHeader("content-type", "text/javascript"); return res.end("window.adLoaded = true;"); }
    if (req.url.startsWith("/article/")) {
      agents.push(req.headers["user-agent"] ?? "");
      res.setHeader("content-type", "text/html");
      const slug = req.url.split("/").pop();
      return res.end(`<!doctype html><title>Story: ${slug}</title><body style="background:#fff"><script src="/ads/banner-ad.js"></script><div class="ad-box" id="adbox">BUY ROCKS</div><h1>Story about ${slug}</h1><p><a id="next" href="/article/followup">Follow-up</a></p><p><a id="bad" href="file:///etc/passwd">Bad link</a></p>`);
    }
    if (req.url === "/v1/audio/transcriptions") {
      // Speech-to-text stand-in: checks the upload looks right, then "hears" a fixed sentence.
      const parts = [];
      req.on("data", (c) => parts.push(c));
      req.on("end", () => {
        const body = Buffer.concat(parts).toString("latin1");
        requests.push({ url: req.url, auth: req.headers.authorization, body: { bytes: body.length } });
        res.setHeader("content-type", "application/json");
        if (!/multipart\/form-data/.test(req.headers["content-type"] ?? "") || !/name="file"; filename="dictation\.\w+"/.test(body) || !/name="model"/.test(body)) {
          res.statusCode = 400;
          return res.end(JSON.stringify({ error: { message: "expected a multipart upload with file and model" } }));
        }
        res.end(JSON.stringify({ text: "remind me to water the ferns" }));
      });
      return;
    }
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = raw ? JSON.parse(raw) : {};
      requests.push({ url: req.url, auth: req.headers.authorization, body });
      res.setHeader("content-type", "application/json");
      if (req.url === "/v1/responses") return res.end(JSON.stringify(fakeResponses(body, res)));
      if (req.url === "/v1/embeddings") {
        const input = Array.isArray(body.input) ? body.input : [body.input];
        return res.end(JSON.stringify({ data: input.map((t, index) => ({ index, embedding: fakeEmbedding(t) })) }));
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: { message: "not found" } }));
    });
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve({ server, requests, hits, agents, state, url: `http://127.0.0.1:${server.address().port}/v1` })));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { url } = await startMockLlm(Number(process.env.PORT ?? 8787));
  console.log("Mock model service running at", url);
}
