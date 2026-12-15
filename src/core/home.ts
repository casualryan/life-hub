// The Home screen is a grid of widgets the user can move, resize, add and remove.
import { kvGet, kvSet, type Db } from "./db.ts";

export const HOME_COLS = 12;

export interface WidgetInfo {
  id: string;
  name: string;
  description: string;
  /** Size when first added, in grid cells. */
  w: number;
  h: number;
  minW: number;
  minH: number;
  /** Fetches from the internet when shown. */
  online?: boolean;
}

export const WIDGETS: WidgetInfo[] = [
  { id: "note", name: "Petunia's note", description: "A short note from Petunia about what you have been up to, written once a day.", w: 8, h: 3, minW: 3, minH: 2 },
  { id: "today", name: "Today", description: "Today's calendar events, reminders and tasks that are due.", w: 4, h: 6, minW: 3, minH: 3 },
  { id: "focus", name: "Focus", description: "Start a focus session with one click, and see your focus time this week.", w: 4, h: 6, minW: 3, minH: 3 },
  { id: "goals", name: "Goals", description: "Your goals, with how far along each one is and whether you are on pace.", w: 4, h: 5, minW: 3, minH: 3 },
  { id: "writing", name: "Writing progress", description: "Word counts for the Scrivener projects or documents you pick, with today's and this week's change.", w: 4, h: 4, minW: 3, minH: 3 },
  { id: "advisor", name: "From the Advisor", description: "The suggestions from your latest weekly review.", w: 6, h: 6, minW: 3, minH: 3 },
  { id: "weather", name: "Weather", description: "Now and the next few days for a place you choose.", w: 4, h: 5, minW: 3, minH: 3, online: true },
  { id: "news", name: "News", description: "Headlines from the news feeds you choose.", w: 6, h: 6, minW: 3, minH: 3, online: true },
  { id: "projects", name: "Projects", description: "Your projects, one click away.", w: 6, h: 4, minW: 3, minH: 2 },
  { id: "revisit", name: "Worth revisiting", description: "A few older memories brought back each day.", w: 6, h: 4, minW: 3, minH: 2 },
  { id: "recent", name: "Recently touched", description: "The memories you saved or changed most recently.", w: 6, h: 4, minW: 3, minH: 2 },
];

export interface LayoutItem {
  /** Widget id. */
  i: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export function defaultLayout(): LayoutItem[] {
  return [
    { i: "note", x: 0, y: 0, w: 8, h: 3 },
    { i: "weather", x: 8, y: 0, w: 4, h: 5 },
    { i: "today", x: 0, y: 3, w: 4, h: 6 },
    { i: "focus", x: 4, y: 3, w: 4, h: 6 },
    { i: "writing", x: 8, y: 5, w: 4, h: 4 },
    { i: "advisor", x: 0, y: 9, w: 6, h: 6 },
    { i: "news", x: 6, y: 9, w: 6, h: 6 },
  ];
}

/** Makes a stored or incoming layout safe to use: known widgets only, once each, inside the grid. */
export function cleanLayout(raw: unknown): LayoutItem[] {
  if (!Array.isArray(raw)) return defaultLayout();
  const seen = new Set<string>();
  const out: LayoutItem[] = [];
  for (const r of raw) {
    const info = WIDGETS.find((w) => w.id === r?.i);
    if (!info || seen.has(info.id)) continue;
    seen.add(info.id);
    const int = (v: unknown, fallback: number) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : fallback);
    const w = Math.min(HOME_COLS, Math.max(info.minW, int(r.w, info.w)));
    const h = Math.min(40, Math.max(info.minH, int(r.h, info.h)));
    out.push({ i: info.id, x: Math.min(HOME_COLS - w, Math.max(0, int(r.x, 0))), y: Math.min(500, Math.max(0, int(r.y, 0))), w, h });
  }
  return out;
}

/** Where a newly added widget goes: full size, below everything else. */
export function addWidget(layout: LayoutItem[], id: string): LayoutItem[] {
  const info = WIDGETS.find((w) => w.id === id);
  if (!info || layout.some((l) => l.i === id)) return layout;
  const bottom = layout.reduce((n, l) => Math.max(n, l.y + l.h), 0);
  return [...layout, { i: id, x: 0, y: bottom, w: info.w, h: info.h }];
}

export class HomeStore {
  constructor(private db: Db) {}

  layout(): LayoutItem[] {
    const stored = kvGet(this.db, "homeLayout");
    if (!stored) return defaultLayout();
    try {
      return cleanLayout(JSON.parse(stored));
    } catch {
      return defaultLayout();
    }
  }

  save(layout: unknown): LayoutItem[] {
    const clean = cleanLayout(layout);
    kvSet(this.db, "homeLayout", JSON.stringify(clean));
    return clean;
  }

  reset(): LayoutItem[] {
    return this.save(defaultLayout());
  }
}
