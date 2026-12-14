import type { Db } from "./db.ts";
import { kvGet, kvSet } from "./db.ts";
import type { ChatModel } from "./llm.ts";
import type { Memory } from "./memory.ts";
import { PROJECT_CATEGORY, type Briefing, type Item } from "./types.ts";

const DAY = 24 * 60 * 60 * 1000;

/** Local calendar day, e.g. 2026-12-14. */
export function dayKey(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** A stable pseudo-random pick that changes each day but not within a day. */
function pickForDay<T extends { id: number }>(items: T[], day: string, n: number): T[] {
  const seed = [...day].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619), 2166136261);
  const score = (id: number) => Math.imul((seed ^ id) >>> 0, 2654435761) >>> 0;
  return [...items].sort((a, b) => score(a.id) - score(b.id)).slice(0, n);
}

/** Gathers what the Today page shows. Pure data, no model involved. */
export function buildBriefing(memory: Memory, pendingSuggestions: number, now = new Date()): Briefing {
  const all = memory.listItems({ limit: 500 });
  const age = (i: Item) => now.getTime() - new Date(i.updated_at).getTime();
  const notProjects = all.filter((i) => i.category !== PROJECT_CATEGORY);
  // Prefer things untouched for a week; in a young database settle for a day.
  let stale = notProjects.filter((i) => age(i) >= 7 * DAY);
  if (!stale.length) stale = notProjects.filter((i) => age(i) >= DAY);
  return {
    date: dayKey(now),
    total: all.length,
    addedThisWeek: all.filter((i) => now.getTime() - new Date(i.created_at).getTime() < 7 * DAY).length,
    recent: all.slice(0, 5),
    revisit: pickForDay(stale, dayKey(now), 3),
    projects: all.filter((i) => i.category === PROJECT_CATEGORY).map((item) => ({ item, linked: memory.linksOf(item.id).length })),
    pendingSuggestions,
  };
}

/** A short note from Petunia for the day, written once per day and then reused. */
export async function briefingNote(db: Db, briefing: Briefing, model: ChatModel): Promise<string> {
  const key = `briefing:${briefing.date}`;
  const cached = kvGet(db, key);
  if (cached) return cached;
  if (!briefing.total) return "";
  const brief = (i: Item) => ({ category: i.category, title: i.title, content: i.content.slice(0, 300) });
  const out = await model.complete(
    [
      {
        role: "system",
        content:
          "You are Petunia, the assistant inside Life Hub. Write today's daily briefing note for the user: two to four plain, warm sentences, no lists, no headings. " +
          "Mention what they have been working on lately and nudge them toward one of the older items worth revisiting, with a concrete next thought if one is obvious. " +
          "Use only the information given; do not invent details, events or deadlines.",
      },
      {
        role: "user",
        content: JSON.stringify({
          today: new Date().toDateString(),
          recently_touched: briefing.recent.map(brief),
          older_items_worth_revisiting: briefing.revisit.map(brief),
          projects: briefing.projects.map((p) => ({ title: p.item.title, memories: p.linked })),
          tidy_up_suggestions_waiting: briefing.pendingSuggestions,
        }),
      },
    ],
    [],
  );
  const note = out.content.trim();
  if (note) kvSet(db, key, note);
  return note;
}
