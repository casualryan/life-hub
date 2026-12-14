// Google Calendar: sign-in (OAuth for desktop apps, with PKCE and a loopback redirect) and events
// on the user's main calendar. Talks to Google directly with the user's own client ID.
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";

export interface GoogleEndpoints {
  auth: string;
  token: string;
  /** e.g. https://www.googleapis.com/calendar/v3 */
  api: string;
}

export const GOOGLE: GoogleEndpoints = { auth: "https://accounts.google.com/o/oauth2/v2/auth", token: "https://oauth2.googleapis.com/token", api: "https://www.googleapis.com/calendar/v3" };
export const CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar.events";

export interface GoogleClient {
  clientId: string;
  clientSecret: string;
}

/** Where the long-lived sign-in is kept (the app stores it encrypted). */
export interface TokenStore {
  load(): string | null;
  save(refreshToken: string | null): void;
}

export interface CalEvent {
  id: string;
  title: string;
  /** A day ("2026-12-15") for all-day events, otherwise an exact moment (UTC ISO). */
  start: string;
  /** For all-day events this is the last day, inclusive. */
  end: string;
  allDay: boolean;
  location: string;
  description: string;
  link: string | null;
}

export interface EventInput {
  title?: string;
  start?: string;
  end?: string | null;
  location?: string;
  description?: string;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const b64url = (b: Buffer) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const addDays = (day: string, n: number) => {
  const d = new Date(day + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

function moment(value: string, what: string): Date {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) throw new Error(`${what} is not a date and time I can read: ${value}. Use the form 2026-12-15T15:00.`);
  return d;
}

/** Turns start/end as the app writes them into Google's event fields. */
export function toGoogleTimes(start: string, end: string | null | undefined, timeZone: string): { start: object; end: object } {
  if (DAY.test(start)) {
    const last = end && DAY.test(end) ? end : start;
    if (last < start) throw new Error("The event ends before it starts.");
    return { start: { date: start }, end: { date: addDays(last, 1) } }; // Google's end day is exclusive
  }
  const s = moment(start, "The start");
  const e = end ? moment(end, "The end") : new Date(s.getTime() + 60 * 60_000);
  if (e <= s) throw new Error("The event ends before it starts.");
  return { start: { dateTime: s.toISOString(), timeZone }, end: { dateTime: e.toISOString(), timeZone } };
}

export function fromGoogle(g: any): CalEvent {
  const allDay = !!g.start?.date;
  return {
    id: String(g.id),
    title: g.summary || "(no title)",
    start: allDay ? g.start.date : new Date(g.start?.dateTime).toISOString(),
    end: allDay ? addDays(g.end?.date ?? addDays(g.start.date, 1), -1) : new Date(g.end?.dateTime ?? g.start?.dateTime).toISOString(),
    allDay,
    location: g.location ?? "",
    description: g.description ?? "",
    link: g.htmlLink ?? null,
  };
}

export class NotConnected extends Error {
  constructor(message = "Google Calendar is not connected. Connect it on the Calendar tab.") {
    super(message);
  }
}

export class GoogleCalendar {
  private access: { token: string; expires: number } | null = null;

  constructor(
    private client: () => GoogleClient | null,
    private store: TokenStore,
    private endpoints: GoogleEndpoints = GOOGLE,
    private timeZone: () => string = () => Intl.DateTimeFormat().resolvedOptions().timeZone,
  ) {}

  get connected(): boolean {
    return !!this.client() && !!this.store.load();
  }

  disconnect(): void {
    this.store.save(null);
    this.access = null;
  }

  /**
   * Signs in: opens Google's consent page in the browser and waits for it to send the user back
   * to a one-time address on this computer. Nothing but this app can complete the exchange (PKCE).
   */
  async connect(openBrowser: (url: string) => void | Promise<void>, timeoutMs = 5 * 60_000): Promise<void> {
    const client = this.client();
    if (!client?.clientId || !client.clientSecret) throw new Error("Add your Google client ID and client secret first.");
    const verifier = b64url(randomBytes(48));
    const state = b64url(randomBytes(16));
    const server = createServer();
    await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    const redirect = `http://127.0.0.1:${(server.address() as any).port}`;
    try {
      const code = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Signing in took too long and was cancelled. Try Connect again.")), timeoutMs);
        server.on("request", (req, res) => {
          const url = new URL(req.url ?? "/", redirect);
          if (url.pathname !== "/") return void res.writeHead(404).end();
          const ok = url.searchParams.get("state") === state && !!url.searchParams.get("code");
          res.writeHead(ok ? 200 : 400, { "content-type": "text/html; charset=utf-8" });
          res.end(`<!doctype html><meta charset="utf-8"><title>Life Hub</title><body style="font-family:system-ui;background:#0a0f1e;color:#e8ecf5;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><h2>${ok ? "Google Calendar is connected" : "That didn't work"}</h2><p>${ok ? "You can close this tab and go back to Life Hub." : "Go back to Life Hub and press Connect again."}</p></div>`);
          if (url.searchParams.get("state") !== state) return; // not our sign-in; keep waiting
          clearTimeout(timer);
          const error = url.searchParams.get("error");
          if (error) reject(new Error(error === "access_denied" ? "Access was not granted, so nothing was connected." : `Google reported a problem: ${error}`));
          else if (ok) resolve(url.searchParams.get("code")!);
        });
        const params = new URLSearchParams({
          client_id: client.clientId, redirect_uri: redirect, response_type: "code", scope: CALENDAR_SCOPE,
          code_challenge: b64url(createHash("sha256").update(verifier).digest()), code_challenge_method: "S256",
          access_type: "offline", prompt: "consent", state,
        });
        Promise.resolve(openBrowser(`${this.endpoints.auth}?${params}`)).catch(reject);
      });
      const tokens = await this.tokenRequest({ grant_type: "authorization_code", code, redirect_uri: redirect, code_verifier: verifier }, client);
      if (!tokens.refresh_token) throw new Error("Google did not provide a lasting sign-in. Press Connect again.");
      this.store.save(tokens.refresh_token);
      this.access = { token: tokens.access_token, expires: Date.now() + (Number(tokens.expires_in) || 3600) * 1000 };
    } finally {
      server.close();
      server.closeAllConnections?.();
    }
  }

  private async tokenRequest(fields: Record<string, string>, client: GoogleClient): Promise<any> {
    let res: Response;
    try {
      res = await fetch(this.endpoints.token, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ ...fields, client_id: client.clientId, client_secret: client.clientSecret }) });
    } catch {
      throw new Error("Couldn't reach Google. Check your internet connection.");
    }
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (data.error === "invalid_grant") {
        this.disconnect();
        throw new NotConnected("Google signed Life Hub out (this happens every 7 days while your Google project is in “Testing”). Press Connect on the Calendar tab to sign in again.");
      }
      if (data.error === "invalid_client") throw new Error("Google did not recognise the client ID or client secret. Check them on the Calendar tab.");
      throw new Error(`Google sign-in failed: ${data.error_description ?? data.error ?? res.status}`);
    }
    return data;
  }

  private async token(): Promise<string> {
    if (this.access && this.access.expires - 60_000 > Date.now()) return this.access.token;
    const client = this.client();
    const refresh = this.store.load();
    if (!client || !refresh) throw new NotConnected();
    const t = await this.tokenRequest({ grant_type: "refresh_token", refresh_token: refresh }, client);
    this.access = { token: t.access_token, expires: Date.now() + (Number(t.expires_in) || 3600) * 1000 };
    return this.access.token;
  }

  private async call(method: string, path: string, body?: unknown, retry = true): Promise<any> {
    const token = await this.token();
    let res: Response;
    try {
      res = await fetch(this.endpoints.api + path, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
    } catch {
      throw new Error("Couldn't reach Google Calendar. Check your internet connection.");
    }
    if (res.status === 401 && retry) {
      this.access = null;
      return this.call(method, path, body, false);
    }
    if (res.status === 204) return null;
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 404 || res.status === 410) throw new Error("That event is no longer on the calendar.");
      const msg = String(data?.error?.message ?? res.status);
      if (res.status === 403 && /has not been used|disabled/i.test(msg)) throw new Error("The Google Calendar API is not switched on in your Google Cloud project. Enable it there, wait a minute, and try again.");
      throw new Error(`Google Calendar answered with an error: ${msg}`);
    }
    return data;
  }

  private static eventPath = (id?: string) => "/calendars/primary/events" + (id ? "/" + encodeURIComponent(id) : "");

  /** Events that overlap the given span, in order. Repeating events come back as separate occurrences. */
  async listEvents(from: Date, to: Date): Promise<CalEvent[]> {
    const out: CalEvent[] = [];
    let pageToken = "";
    for (let page = 0; page < 10; page++) {
      const q = new URLSearchParams({ timeMin: from.toISOString(), timeMax: to.toISOString(), singleEvents: "true", orderBy: "startTime", maxResults: "250", ...(pageToken ? { pageToken } : {}) });
      const data = await this.call("GET", `${GoogleCalendar.eventPath()}?${q}`);
      for (const g of data.items ?? []) if (g.status !== "cancelled" && g.start) out.push(fromGoogle(g));
      pageToken = data.nextPageToken ?? "";
      if (!pageToken) break;
    }
    return out;
  }

  async getEvent(id: string): Promise<CalEvent> {
    return fromGoogle(await this.call("GET", GoogleCalendar.eventPath(id)));
  }

  async createEvent(input: EventInput): Promise<CalEvent> {
    const title = String(input.title ?? "").trim();
    if (!title) throw new Error("An event needs a title.");
    if (!input.start) throw new Error("An event needs a start.");
    const body = { summary: title, location: input.location ?? "", description: input.description ?? "", ...toGoogleTimes(String(input.start), input.end, this.timeZone()) };
    return fromGoogle(await this.call("POST", GoogleCalendar.eventPath(), body));
  }

  async updateEvent(id: string, patch: EventInput): Promise<CalEvent> {
    const body: Record<string, unknown> = {};
    if (patch.title !== undefined) {
      if (!String(patch.title).trim()) throw new Error("An event needs a title.");
      body.summary = String(patch.title).trim();
    }
    if (patch.location !== undefined) body.location = patch.location;
    if (patch.description !== undefined) body.description = patch.description;
    if (patch.start !== undefined || patch.end !== undefined) {
      const cur = await this.getEvent(id);
      const start = patch.start ?? cur.start;
      // Moving the start keeps the length unless a new end is given.
      let end = patch.end ?? null;
      if (end === null && patch.start !== undefined) {
        if (DAY.test(start)) end = cur.allDay ? addDays(start, Math.round((Date.parse(cur.end) - Date.parse(cur.start)) / 86_400_000)) : start;
        else if (!cur.allDay) end = new Date(moment(start, "The start").getTime() + (Date.parse(cur.end) - Date.parse(cur.start))).toISOString();
      } else if (end === null) end = cur.end;
      Object.assign(body, toGoogleTimes(start, end, this.timeZone()));
    }
    return fromGoogle(await this.call("PATCH", GoogleCalendar.eventPath(id), body));
  }

  async deleteEvent(id: string): Promise<void> {
    await this.call("DELETE", GoogleCalendar.eventPath(id));
  }
}
