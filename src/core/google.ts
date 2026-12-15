// Google Calendar: sign-in (OAuth for desktop apps, with PKCE and a loopback redirect) and events
// on the user's main calendar. Talks to Google directly with the user's own client ID.
import { createHash, createSign, randomBytes } from "node:crypto";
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

/** A Google "service account": a robot account the user shares their calendar with. */
export interface ServiceAccount {
  email: string;
  privateKey: string;
  /** The calendar it was given access to (usually the user's Gmail address). Empty until connected. */
  calendarId: string;
}

export interface ServiceStore {
  load(): ServiceAccount | null;
  save(account: ServiceAccount | null): void;
}

/** Reads the key file Google lets you download for a service account. */
export function parseServiceKey(json: string): { email: string; privateKey: string } {
  let k: any;
  try {
    k = JSON.parse(json);
  } catch {
    throw new Error("That file is not a Google key file. Choose the .json file Google downloaded when you created the key.");
  }
  if (k?.type !== "service_account" || !k.client_email || !/BEGIN PRIVATE KEY/.test(k.private_key ?? "")) {
    throw new Error(k?.installed || k?.web ? "That is an OAuth client file, not a service account key. Create the key under Service Accounts → Keys." : "That file is not a service account key. Choose the .json file Google downloaded when you created the key.");
  }
  return { email: String(k.client_email), privateKey: String(k.private_key) };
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
  /** A reminder Life Hub put on the calendar (a short event that notifies at its start). */
  reminder: boolean;
  /** A reminder or dated to-do that has been ticked off. */
  done: boolean;
  /** For a repeating event: the id of the whole series (deleting that stops it). */
  seriesId: string | null;
}

export interface EventInput {
  title?: string;
  start?: string;
  end?: string | null;
  location?: string;
  description?: string;
  /** Have Google notify this many minutes before the start (0 = at the start). Undefined keeps the calendar's default. */
  notifyMinutesBefore?: number | null;
  /** Marks the event as a Life Hub reminder: 15 minutes long, notifying at its start. */
  reminder?: boolean;
  /** Makes it a repeating event: daily, weekdays, weekly or monthly. */
  repeat?: string;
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

/** A finished to-do shows with a tick in front of its title on Google Calendar itself (and so on the phone). */
const DONE_MARK = /^✓ /;

export function fromGoogle(g: any): CalEvent {
  const allDay = !!g.start?.date;
  return {
    id: String(g.id),
    title: String(g.summary || "(no title)").replace(DONE_MARK, ""),
    done: !!g.extendedProperties?.private?.done,
    start: allDay ? g.start.date : new Date(g.start?.dateTime).toISOString(),
    end: allDay ? addDays(g.end?.date ?? addDays(g.start.date, 1), -1) : new Date(g.end?.dateTime ?? g.start?.dateTime).toISOString(),
    allDay,
    location: g.location ?? "",
    description: g.description ?? "",
    link: g.htmlLink ?? null,
    reminder: g.extendedProperties?.private?.lifehub === "reminder",
    seriesId: g.recurringEventId ?? (g.recurrence?.length ? g.id : null),
  };
}

export class NotConnected extends Error {
  constructor(message = "Google Calendar is not connected. Connect it on the Calendar tab.") {
    super(message);
  }
}

const RRULES: Record<string, string> = { daily: "RRULE:FREQ=DAILY", weekdays: "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", weekly: "RRULE:FREQ=WEEKLY", monthly: "RRULE:FREQ=MONTHLY" };

export class GoogleCalendar {
  private access: { token: string; expires: number } | null = null;

  constructor(
    private client: () => GoogleClient | null,
    private store: TokenStore,
    private endpoints: GoogleEndpoints = GOOGLE,
    private timeZone: () => string = () => Intl.DateTimeFormat().resolvedOptions().timeZone,
    private service: ServiceStore = { load: () => null, save: () => {} },
  ) {}

  /** The robot account in use, once its calendar access has been confirmed. */
  private robot(): ServiceAccount | null {
    const s = this.service.load();
    return s?.calendarId ? s : null;
  }

  get connected(): boolean {
    return !!this.robot() || (!!this.client() && !!this.store.load());
  }

  get mode(): "service" | "signin" | null {
    return this.robot() ? "service" : this.connected ? "signin" : null;
  }

  disconnect(): void {
    this.store.save(null);
    const s = this.service.load();
    if (s) this.service.save({ ...s, calendarId: "" }); // keep the key so reconnecting is one step
    this.access = null;
  }

  /** Remembers a service account key. Its calendar still has to be shared and connected. */
  setServiceKey(json: string): string {
    const key = parseServiceKey(json);
    this.service.save({ ...key, calendarId: "" });
    this.access = null;
    return key.email;
  }

  /** Confirms the robot account can reach the user's calendar, then starts using it. */
  async connectService(calendarId: string): Promise<void> {
    const key = this.service.load();
    if (!key) throw new Error("Choose the service account key file first.");
    const id = calendarId.trim();
    if (!id) throw new Error("Enter your calendar's address (usually your Gmail address).");
    const trial: ServiceAccount = { ...key, calendarId: id };
    this.access = null;
    const token = await this.serviceToken(trial);
    let res: Response;
    try {
      res = await fetch(`${this.endpoints.api}/calendars/${encodeURIComponent(id)}/events?maxResults=1`, { headers: { authorization: `Bearer ${token}` } });
    } catch {
      throw new Error("Couldn't reach Google Calendar. Check your internet connection.");
    }
    if (res.status === 404) throw new Error(`Google has no calendar "${id}" that is shared with ${key.email}. Check the address, and that you shared the calendar with that exact email.`);
    if (!res.ok) {
      const msg = String(((await res.json().catch(() => ({}))) as any)?.error?.message ?? res.status);
      if (res.status === 403 && /has not been used|disabled/i.test(msg)) throw new Error("The Google Calendar API is not switched on in your Google Cloud project. Enable it there, wait a minute, and try again.");
      throw new Error(`Google Calendar answered with an error: ${msg}`);
    }
    // Reading works. Changing needs the "Make changes to events" permission; check it now rather than at the first booking.
    const probe = await fetch(`${this.endpoints.api}/calendars/${encodeURIComponent(id)}/events`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ summary: "Life Hub connection check", ...toGoogleTimes(new Date(Date.now() + 3600_000).toISOString(), null, this.timeZone()) }),
    });
    if (probe.status === 403) throw new Error(`${key.email} can see your calendar but not change it. In Google Calendar's sharing settings, set its permission to "Make changes to events".`);
    if (probe.ok) {
      const made: any = await probe.json();
      await fetch(`${this.endpoints.api}/calendars/${encodeURIComponent(id)}/events/${encodeURIComponent(made.id)}`, { method: "DELETE", headers: { authorization: `Bearer ${token}` } });
    }
    this.service.save(trial);
  }

  private async serviceToken(s: ServiceAccount): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    const enc = (o: object) => b64url(Buffer.from(JSON.stringify(o)));
    const unsigned = `${enc({ alg: "RS256", typ: "JWT" })}.${enc({ iss: s.email, scope: CALENDAR_SCOPE, aud: this.endpoints.token, iat: now, exp: now + 3600 })}`;
    let signature: string;
    try {
      signature = b64url(createSign("RSA-SHA256").update(unsigned).sign(s.privateKey));
    } catch {
      throw new Error("The service account key could not be used. Download a fresh key file and choose it again.");
    }
    let res: Response;
    try {
      res = await fetch(this.endpoints.token, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${unsigned}.${signature}` }) });
    } catch {
      throw new Error("Couldn't reach Google. Check your internet connection.");
    }
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error === "invalid_grant" ? "Google rejected the service account key. It may have been deleted in the Cloud console; create a new key and choose it again." : `Google sign-in failed: ${data.error_description ?? data.error ?? res.status}`);
    this.access = { token: data.access_token, expires: Date.now() + (Number(data.expires_in) || 3600) * 1000 };
    return data.access_token;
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
    const robot = this.robot();
    if (robot) return this.serviceToken(robot);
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

  private eventPath(id?: string): string {
    return `/calendars/${encodeURIComponent(this.robot()?.calendarId || "primary")}/events` + (id ? "/" + encodeURIComponent(id) : "");
  }

  /** Events that overlap the given span, in order. Repeating events come back as separate occurrences. */
  async listEvents(from: Date, to: Date): Promise<CalEvent[]> {
    const out: CalEvent[] = [];
    let pageToken = "";
    for (let page = 0; page < 10; page++) {
      const q = new URLSearchParams({ timeMin: from.toISOString(), timeMax: to.toISOString(), singleEvents: "true", orderBy: "startTime", maxResults: "250", ...(pageToken ? { pageToken } : {}) });
      const data = await this.call("GET", `${this.eventPath()}?${q}`);
      for (const g of data.items ?? []) if (g.status !== "cancelled" && g.start) out.push(fromGoogle(g));
      pageToken = data.nextPageToken ?? "";
      if (!pageToken) break;
    }
    return out;
  }

  async getEvent(id: string): Promise<CalEvent> {
    return fromGoogle(await this.call("GET", this.eventPath(id)));
  }

  async createEvent(input: EventInput): Promise<CalEvent> {
    const title = String(input.title ?? "").trim();
    if (!title) throw new Error("An event needs a title.");
    if (!input.start) throw new Error("An event needs a start.");
    const start = String(input.start);
    const end = input.reminder && !DAY.test(start) && !input.end ? new Date(moment(start, "The start").getTime() + 15 * 60_000).toISOString() : input.end;
    const notify = input.notifyMinutesBefore ?? (input.reminder && !DAY.test(start) ? 0 : null);
    const body = {
      summary: title, location: input.location ?? "", description: input.description ?? "",
      ...toGoogleTimes(start, end, this.timeZone()),
      ...(notify !== null && notify >= 0 && !DAY.test(start) ? { reminders: { useDefault: false, overrides: [{ method: "popup", minutes: Math.min(Math.round(notify), 40320) }] } } : {}),
      ...(input.reminder ? { extendedProperties: { private: { lifehub: "reminder" } } } : {}),
      ...(RRULES[String(input.repeat ?? "").toLowerCase()] ? { recurrence: [RRULES[String(input.repeat).toLowerCase()]] } : {}),
    };
    return fromGoogle(await this.call("POST", this.eventPath(), body));
  }

  async updateEvent(id: string, patch: EventInput): Promise<CalEvent> {
    const body: Record<string, unknown> = {};
    if (patch.title !== undefined) {
      if (!String(patch.title).trim()) throw new Error("An event needs a title.");
      body.summary = String(patch.title).trim();
    }
    if (patch.location !== undefined) body.location = patch.location;
    if (patch.description !== undefined) body.description = patch.description;
    if (typeof patch.notifyMinutesBefore === "number" && patch.notifyMinutesBefore >= 0) body.reminders = { useDefault: false, overrides: [{ method: "popup", minutes: Math.min(Math.round(patch.notifyMinutesBefore), 40320) }] };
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
    return fromGoogle(await this.call("PATCH", this.eventPath(id), body));
  }

  /** Ticks a dated to-do or reminder off (or un-ticks it). It stays on the calendar, marked as done. */
  async setDone(id: string, done: boolean, now = new Date()): Promise<CalEvent> {
    const cur = await this.call("GET", this.eventPath(id));
    const title = String(cur.summary || "").replace(DONE_MARK, "");
    return fromGoogle(await this.call("PATCH", this.eventPath(id), { summary: (done ? "✓ " : "") + title, extendedProperties: { private: { ...(cur.extendedProperties?.private ?? {}), done: done ? now.toISOString() : null } } }));
  }

  async deleteEvent(id: string): Promise<void> {
    await this.call("DELETE", this.eventPath(id));
  }
}
