# Life Hub privacy policy

Life Hub is a personal desktop app. It has no server of its own and its author collects nothing.

- **Where your data lives.** Your memories, tasks, chat history and settings are stored in a database on your own computer. Backups go to the folder you choose.
- **What leaves your computer.** Only what is needed to do what you ask:
  - Messages to the assistant, and voice recordings when you use dictation, are sent to the AI service you configured (by default OpenAI), using your own API key.
  - If you connect Google Calendar, Life Hub reads and changes events on your calendar by talking directly to Google, using your own Google service account or client ID. Calendar data is shown in the app and is not sent anywhere else, except that events the assistant looks up are included in that conversation with the AI service.
  - If you choose a place in the Weather widget, that place's coordinates are sent to the weather service Open-Meteo to get the forecast. Nothing else about you is sent.
  - If you add feeds to the News widget, Life Hub downloads those feeds from their publishers, as a browser would. Nothing is fetched while no feed is added. A headline you click opens the publisher's page inside Life Hub, in a separate box that has no access to your memories, files or computer; that page can set its own cookies, as in any browser. Staff reports (Advisor, Editor) are written by the same AI service as the assistant, from the material they read.
  - Checking for updates asks GitHub for the newest version.
- **Google user data.** Life Hub requests the `calendar.events` permission only. It uses it to show, add, change and delete events at your request. The sign-in is stored encrypted on your computer. Nothing is shared with or sold to anyone. Disconnect at any time on the Calendar tab, or at myaccount.google.com/permissions.
- **No tracking.** No analytics, advertising or telemetry.

Questions: open an issue at https://github.com/casualryan/life-hub/issues

The reader's ad blocking uses public filter lists (EasyList, EasyPrivacy and uBlock Origin's lists). Life Hub downloads them from GitHub every few days and keeps them on this PC; nothing about the pages you read is sent anywhere by the blocker.

The Researcher sends your question to the model service (OpenAI), which runs the web searches and returns the report. Nothing else from Life Hub is sent with it unless the question itself needs your notes.
