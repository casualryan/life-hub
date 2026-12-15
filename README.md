# Life Hub

A full-screen personal command center for Windows with an AI assistant that keeps a searchable long-term memory of what you tell it.

## Installing

1. Open the [Releases page](https://github.com/casualryan/life-hub/releases) and download the newest `Life Hub Setup ….exe`.
2. Run it. Windows may show "Windows protected your PC" because the installer is not code-signed; choose **More info → Run anyway**.
3. On first launch, Settings opens. Paste your API key, check the model name (it defaults to `gpt-6-luna`), and press **Save and test connection**.

Installing a newer release over an older one keeps all your data.

## What works today

- **Tabs.** Home, Memory, Files, Calendar and Apps across the top, with Petunia docked on the right of every tab (Ctrl+. hides or shows her). Apps is a placeholder for now.
- **Files.** Browse your folders and drives, preview images and text, search names inside any folder, pin folders you use often, and open files in their usual program. Browsing never changes anything.
- **Overlay.** Ctrl+Alt+Space shows or hides Life Hub from anywhere; Ctrl+Alt+N opens a small quick-capture box to tell Petunia something without leaving what you're doing. Both shortcuts can be changed in Settings, where you can also have Life Hub open when Windows starts. Closing the window keeps it running next to the clock; right-click that icon to quit.
- **Updates.** Settings → Check for updates looks at this repository's releases, downloads the newest installer, checks it arrived intact and installs it. This only works while the repository is public.
- **Tasks and reminders.** Tell Petunia "remind me at 1 to get lunch" or add tasks on the Calendar tab. Reminders pop up as Windows notifications while Life Hub is running (including in the tray). No Google needed.
- **Pings.** When a reminder's time comes, Life Hub rings: a pop-up in the corner with Done and Snooze (10 minutes, 1 hour, tomorrow), a short sound, and a Windows notification. Anything that came due while the computer was off is listed as "While you were away" at the next start. Reminders can repeat (every day, weekday, week or month). Add one on the Calendar tab ("+ Reminder at a time") or tell Petunia.
- **Goals.** The Goals tab holds things to keep up ("write 5 hours a week") and things to reach by a date ("finish the draft by March"). Focus time and word counts are counted automatically; other goals are counted with a +1 button or a list of steps. Life Hub pings when a goal falls behind pace, at check-ins you choose, as a deadline nears and when a goal is met: at most one nudge per goal per day, never in the quiet hours set under Settings. Petunia can set and report on goals, the Advisor's weekly review covers them, and there is a Goals widget for Home.
- **One rule for dates.** With Google Calendar connected, anything with a date or time (appointments, shifts, reminders) is put on Google Calendar so it shows and notifies on your phone too. Life Hub's own list keeps only undated to-dos.
- **Calendar.** Connect your Google Calendar in Settings (a one-time setup: a free Google "service account" that you share your calendar with; the steps are shown there). Then the tab shows a month calendar with the picked day and your tasks beside it, and Petunia can look at, add, move and delete events. Every change she makes has an Undo.
- **Focus timer.** On the Focus tab, pick a project from your own list, optionally a program to open (such as Scrivener), and a length. Every screen except your main one goes dark, with a small timer and an Abort button in the corner of the second. When time is up a soft chime plays and the screens fade back; your main screen is left alone. You can also just ask Petunia ("start 45 minutes on the novel").
- **Reading inside files.** Petunia can read the words in text files, Word documents, rich text, PDFs and Scrivener projects, and search inside them ("where did I mention the sword?"). Reading only: she can never edit a document, and nothing inside a Scrivener project can be moved or deleted through her. Files that hold keys or passwords are never read. The Files tab previews these kinds too.
- **Staff.** Specialists who work for Petunia, on the Staff tab. The **Advisor** writes a short review of your week (what you saved, focus time, tasks, what is coming up) with a few concrete suggestions, every week on the day you pick or whenever you ask. The **Editor** reads a chapter, document or Scrivener project and gives feedback, checking details against your memories. Staff only read and report; they never change anything. You can also ask Petunia ("how was my week?", "have the editor look at chapter 3") and the report appears in the chat.
- **Conversations.** Petunia only looks at the current conversation. It restarts by itself after 30 quiet minutes, or when you press New chat. Old messages stay on screen and memories are unaffected.
- **Dictation.** Click the microphone in the chat or the quick-capture box, speak, click again. The recording goes to the speech-to-text model set in API settings (default `gpt-4o-mini-transcribe`, same key) and the words appear in the box for you to check before sending.
- **Apps strip.** A bar along the bottom shows the programs open in Windows; click one to switch to it.
- **File actions.** Ask Petunia to find or organize files ("put the PDFs in this folder into a Taxes folder"). She shows a plan listing every step; nothing happens until you press Approve, and Undo puts things back. She never overwrites a file, deletions go to the Recycle Bin, and she can only touch your own folders and extra drives, never Windows, program or app-data folders.
- **Chat with memory.** Tell Petunia (the assistant) an idea, goal or fact and it files it under a category. Ask about it later, in different words, and it searches before answering.
- **Nothing is lost.** Everything you type is written word-for-word to a permanent log before the model is contacted. Organized memories link back to those original words.
- **Memory browser.** Browse by category, search by keyword and by meaning, edit or archive memories.
- **Additions and connections.** New information about something already stored is attached to it with its date. Distinct pieces of a bigger thing (a character in a story) become their own memories, connected to it.
- **Projects.** A page per project that gathers everything connected to it. Open a project and tell Petunia something; it lands inside.
- **Undo.** Every change Petunia makes has an Undo button under her reply.
- **Tidy-up.** About once a day while the app is open, Petunia reviews your memories and proposes merges, better categories and missing connections. Nothing changes until you accept, and accepted changes can be undone.
- **Picture blow-up.** In Files, the corner button on a picture's preview shows it large over the window; click beside it or press Esc to put it away.
- **Backdrop mode** (Settings → Overlay, off by default). Hides the Windows taskbar on the main screen so Life Hub takes its place; windows you maximize stop above Life Hub's strip. The taskbar returns when Life Hub is minimized, closed or quit.
- **Apps.** A launcher for the programs in your Start menu: type a name and press Enter, pin favourites, and see what you opened recently.
- **Planner** (Staff tab, or ask Petunia to "plan …"). Looks at your calendar, tasks and projects and lays out realistic steps for a goal. Its suggested to-dos and calendar blocks appear under the report with tick boxes; nothing is added until you add it, and each addition can be undone.
- **Researcher** (Staff tab, or ask Petunia to "research …"). Searches the web through the model service and writes a short report with its sources linked. Reports are kept on the Staff tab and only become memories if you press "Save to memory".
- **Home.** A screen of widgets you arrange yourself. Press "Edit home" to drag widgets by their title, resize them from the corner, remove them or add others. Widgets: Today (events, reminders, due tasks), Focus (one-click start), Writing progress (word counts for the Scrivener projects or documents you pick, with today's and this week's change), From the Advisor (the latest review's suggestions), Weather (a place you choose, from the free Open-Meteo service), News (headlines from the feeds you choose, grouped into topics such as Local, PC gaming or Science, with a tab per topic; a headline opens inside Life Hub in a reader with Back, Reload, Open in browser and Close; the reader blocks ads and trackers and has an optional dark mode, both under Settings → Reader), Petunia's note, Projects, Worth revisiting and Recently touched.
- **Rich formatting.** Petunia can lay out stats, comparisons and lists as tables and bullet points, in her replies and in stored memories.
- **Answer buttons.** When a request is ambiguous, Petunia asks and offers the likely answers as buttons, plus Custom to type your own.
- **Backup.** A full copy of the database is saved once a day to `Documents\\Life Hub Backups` (changeable in Settings), keeping the last 30 days. Settings also has "Export as text files", which writes every memory as a readable file.
- **Keys:** F11 toggles full screen.

Not built yet: see ROADMAP.md.

## Where your data lives

One file: `%APPDATA%\Life Hub\lifehub.db`. To restore a backup, close Life Hub and copy a backup file over it, renamed to `lifehub.db`. The API key is stored in it encrypted with your Windows account.

Text you send in chat, plus memories the assistant looks up, are sent to the model service you configure. Nothing else leaves the computer.

## For developers

```bash
npm install
npm test          # core logic, against a stand-in model
npm start         # build and launch
npm run build && xvfb-run -a node scripts/e2e.mjs   # full app test (Linux)
```

- `src/core` — database, memory search, model adapter, assistant tool loop. No Electron imports; runs in plain Node.
- `src/main` — the desktop shell and the commands the window may call.
- `src/ui` — the React interface.
- `scripts/mock-llm.mjs` — stand-in model service for tests and offline work.
