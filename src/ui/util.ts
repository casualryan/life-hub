export const fmtDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
export const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

export function friendly(error: string): string {
  if (error.includes("NOT_CONFIGURED")) return "Petunia isn't connected yet. Open Settings and add your API key and model. What you typed was still saved to your log.";
  if (error.includes("fetch failed")) return "Couldn't reach the model service. Check your internet connection. What you typed was still saved to your log.";
  return error;
}
