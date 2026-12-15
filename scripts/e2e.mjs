import { generateKeyPairSync } from "node:crypto";
// End-to-end check: launches the real app against the stand-in model service,
// connects it in Settings, saves a memory by chatting, then recalls it.
// Run with: npm run build && xvfb-run -a node scripts/e2e.mjs [screenshot-dir]
import { _electron as electron } from "playwright-core";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { startMockLlm } from "./mock-llm.mjs";

const shots = process.argv[2];
const sheet = (level, int, wis) => `- Overview -\nName: Francis Parker King\nLevel: ${level}\nLifeforce: Health - Full\nResource: Mana - Full\nClass: Occultist (Rank - 0)\nSpecialization: None\nAffinity: None\n- Stats -\nStrength: 5\nAgility: 6\nStamina: 5\nEndurance: 5\nIntelligence: ${int}\nWisdom: ${wis}`;
const FRANK = `In chapter 7 of my story, Frank leveled up from 1 to 3 after a big fight. Here are the stat changes:\n\n${sheet(1, 5, 2)}\n\nNEW\n\n${sheet(3, 7, 4)}`;
const mock = await startMockLlm();
const dataDir = mkdtempSync(join(tmpdir(), "lifehub-e2e-"));
const backupDir = join(dataDir, "backups");
const filesHome = join(mkdtempSync(join(tmpdir(), "lifehub-e2e-files-")), "home");
mkdirSync(join(filesHome, "Stories", "Fox novel"), { recursive: true });
writeFileSync(join(filesHome, "Stories", "Fox novel", "Chapter 7 draft.txt"), "Frank leveled up from 1 to 3 after the fight at the quarry.");
writeFileSync(join(filesHome, "Stories", "ideas.md"), "# Ideas\n\n- Mars taqueria\n- Sidekick dog");
writeFileSync(join(filesHome, "taxes-2026.pdf"), "%PDF");
writeFileSync(join(filesHome, "zz-holiday.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR4nGP4z8CAFWEXHbQSACj/P8Fu7N9hAAAAAElFTkSuQmCC", "base64"));
// A small Scrivener project, as Scrivener 3 lays it out on disk.
const scriv = join(filesHome, "Stories", "Rock Hero.scriv");
mkdirSync(join(scriv, "Files", "Data", "D1"), { recursive: true });
writeFileSync(join(scriv, "Files", "Data", "D1", "content.rtf"), String.raw`{\rtf1\ansi{\fonttbl{\f0 Arial;}}\f0 Frank found the glowing rock in the quarry.\par He pocketed it and went home.}`);
writeFileSync(join(scriv, "Rock Hero.scrivx"), `<ScrivenerProject><Binder><BinderItem UUID="DRAFT" Type="DraftFolder"><Title>Manuscript</Title><Children><BinderItem UUID="D1" Type="Text"><Title>The Quarry</Title></BinderItem></Children></BinderItem></Binder></ScrivenerProject>`);
const scrivBefore = readFileSync(join(scriv, "Files", "Data", "D1", "content.rtf"), "utf8");
const FAKE_APPS = JSON.stringify([
  { pid: 1001, name: "chrome", title: "Inbox - Google Chrome", path: null },
  { pid: 4242, name: "notepad", title: "notes.txt - Notepad", path: null },
  { pid: 7, name: "TextInputHost", title: "Windows Input Experience", path: null },
  { hwnd: 501, pid: 2000, name: "opera", title: "YouTube - Opera", path: null },
  { hwnd: 502, pid: 2000, name: "opera", title: "Gmail - Opera", path: null },
]);
const robotKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const serviceKeyFile = join(mkdtempSync(join(tmpdir(), "lifehub-e2e-key-")), "key.json");
writeFileSync(serviceKeyFile, JSON.stringify({ type: "service_account", client_email: "life-hub@test-project.iam.gserviceaccount.com", private_key: robotKeys.privateKey.export({ type: "pkcs8", format: "pem" }) }));
mock.state.google.service = { email: "life-hub@test-project.iam.gserviceaccount.com", publicKey: robotKeys.publicKey.export({ type: "spki", format: "pem" }), sharedCalendar: null, readOnly: false };
const launch = () =>
  electron.launch({ args: [".", "--no-sandbox", "--disable-gpu", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", ...(process.env.SHOT_SCALE ? [`--force-device-scale-factor=${process.env.SHOT_SCALE}`] : [])], env: { ...process.env, LIFEHUB_DATA_DIR: dataDir, LIFEHUB_BACKUP_DIR: backupDir, LIFEHUB_FILES_HOME: filesHome, LIFEHUB_FOCUS_MINUTE_MS: "1500", LIFEHUB_PING_TICK_MS: "700", LIFEHUB_WEATHER_BASE: mock.url.replace(/\/v1$/, "/weather"), LIFEHUB_WRITING_PICK: scriv, LIFEHUB_FOCUS_APP: "C:\\Program Files\\Scrivener3\\Scrivener.exe", LIFEHUB_SERVICE_KEY: serviceKeyFile, LIFEHUB_GOOGLE_BASE: mock.url.replace(/\/v1$/, "/google"), LIFEHUB_FAKE_APPS: FAKE_APPS, LIFEHUB_BACKDROP_TRIAL_MS: "3000", LIFEHUB_FAKE_PROGRAMS: JSON.stringify([{ id: "a", name: "Steam", path: null, appId: null }, { id: "b", name: "Scrivener 3", path: null, appId: null }, { id: "c", name: "Uninstall Steam", path: null, appId: null }, { id: "d", name: "Calculator", path: null, appId: "x_1!App" }]), LIFEHUB_ADBLOCK_LISTS: mock.url.replace(/\/v1$/, "/adlist.txt"), LIFEHUB_UPDATE_API: mock.url.replace(/\/v1$/, ""), LIFEHUB_WINDOWED: "1" } });

let app = await launch();
let page = await app.firstWindow();
page.on("console", (m) => m.type() === "error" && console.log("console error:", m.text()));
const shot = async (name) => shots && (await page.screenshot({ path: join(shots, name) }));

// First run opens Settings.
const dialog = page.getByRole("dialog", { name: "Settings" });
await dialog.waitFor();
await shot("1-settings.png");
await dialog.getByLabel("API key").fill("test-key");
await dialog.getByLabel("Model name").fill("stand-in");
await dialog.getByLabel("Service address").fill(mock.url);
await dialog.getByRole("button", { name: "Save and test connection" }).click();
await dialog.getByText("Connected.").waitFor();
// The key now sits on its own page; the main settings page shows the connection and a button to reach it.
await dialog.getByRole("button", { name: "Back to settings" }).click();
await dialog.getByText("Connected with stand-in").waitFor();
assert.equal(await dialog.getByLabel("API key").count(), 0, "the API key field is not on the main settings page");
await dialog.getByRole("button", { name: "Open API settings" }).click();
await dialog.getByLabel("API key").waitFor();
await dialog.getByRole("button", { name: "Back to settings" }).click();
// Updates: finds the newer version, downloads it and checks it arrived intact (the test stops before running it).
await dialog.getByRole("button", { name: "Check for updates" }).click();
await dialog.getByText("Version 9.9.9 is available.").waitFor();
await shot("15-settings.png");
await dialog.getByRole("button", { name: "Download and install" }).click();
await dialog.getByText(/Downloaded to .*Life-Hub-Setup-9\.9\.9\.exe/).waitFor();
await dialog.getByRole("button", { name: "Close" }).click();

const until = async (fn, what) => { for (let i = 0; i < 60; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 100)); } assert.fail(what); };
const tab = (name) => page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name }).click();
await shot("0-home-empty.png");
await tab("Memory");

// Save a memory by chatting.
const box = page.getByPlaceholder(/Message Petunia/);
await box.fill("I got a story idea about a guy who gets teleported to mars and it's populated by mexicans");
await box.press("Enter");
await page.getByText('I filed that under "story idea"').waitFor();
await page.locator(".card").filter({ hasText: "teleported to mars" }).first().waitFor();
await page.locator(".sidebar").getByText("story idea").waitFor();

// Recall it with different words.
await box.fill("what was that thing about the red planet?");
await box.press("Enter");
await page.getByText("Here's what I have").waitFor();
await shot("2-chat.png");

// New information about the same thing is attached to it, not filed separately.
await box.fill("also the guy on mars opens a taqueria");
await box.press("Enter");
await page.getByText('Added that to "').waitFor();
await page.locator(".sidebar").getByText("Everything").click();
await page.locator(".card").filter({ hasText: "1 added later" }).waitFor();
assert.equal(await page.locator(".card").count(), 1, "the addition must not create a second memory");

// Open the memory from the chat link; the original words are attached.
await page.locator(".action .link").first().click();
assert.equal(await page.getByText("Your original words").count(), 0, "the original message starts collapsed");
await page.getByRole("button", { name: "Show original message" }).click();
await page.getByText("Your original words").waitFor();
await page.locator(".note-row").filter({ hasText: "taqueria" }).waitFor();
await shot("3-detail.png");

// Undo the addition from the chat: the memory goes back to how it was.
await page.locator(".action").filter({ hasText: "Added to" }).getByRole("button", { name: "Undo" }).click();
await page.locator(".action").filter({ hasText: "Added to" }).getByText("Undone").waitFor();
await page.locator(".note-row").waitFor({ state: "detached" });

// Projects: create one, then tell Petunia something while it is open; it lands inside the project.
await page.getByRole("button", { name: "+ New project" }).click();
await page.getByLabel("New project name").fill("Mars book");
await page.getByLabel("New project name").press("Enter");
await page.locator(".card-title.big").filter({ hasText: "Mars book" }).waitFor();
await box.fill("idea about a martian sidekick dog");
await box.press("Enter");
await page.locator(".main .card").filter({ hasText: "martian sidekick dog" }).click();
await page.locator(".chip").filter({ hasText: "Mars book" }).waitFor();
await shot("5-project.png");

// Tidy-up: proposals wait for a decision; accepting merges, undo restores.
await page.locator(".sidebar").getByText("Tidy-up").click();
await page.getByRole("button", { name: "Run tidy-up now" }).click();
await page.getByText("1 new suggestion.").waitFor();
await page.locator(".sidebar .badge").filter({ hasText: "1" }).waitFor();
await page.getByText("Merge 2 memories into").waitFor();
await shot("6-tidy.png");
await page.locator(".sidebar").getByText("Everything").click();
await page.locator(".main .card").nth(2).waitFor();
assert.equal(await page.locator(".main .card").count(), 3, "a proposal alone must not change anything");
await page.locator(".sidebar").getByText("Tidy-up").click();
await page.getByRole("button", { name: "Accept" }).click();
await page.getByText("No suggestions waiting.").waitFor();
await page.locator(".sidebar").getByText("Everything").click();
await page.locator(".note-row").filter({ hasText: "martian sidekick dog" }).waitFor(); // the Mars memory is still open from earlier
assert.equal(await page.locator(".main .card").count(), 2, "the merged memory should be folded into the kept one");
await page.locator(".sidebar").getByText("Tidy-up").click();
await page.locator(".suggestion").getByRole("button", { name: "Undo" }).click();
await page.locator(".suggestion").getByText("Undone").waitFor();
await page.locator(".sidebar").getByText("Everything").click();
await page.locator(".main .card").nth(2).waitFor();

// A question from Petunia comes with answer buttons; Custom opens a field.
await box.fill("Remind me to take medicine at 6 tomorrow");
await box.press("Enter");
await page.getByText("Did you want 6am or 6pm?").waitFor();
await shot("8-options.png");
await page.getByRole("button", { name: "Custom" }).click();
await page.getByLabel("Custom answer").fill("noon actually");
await page.getByLabel("Custom answer").press("Enter");
await page.getByText("Understood: noon actually.").waitFor();
assert.equal(await page.locator(".options").count(), 0, "buttons belong to the latest question only");
await box.fill("Remind me to call mom at 9");
await box.press("Enter");
await page.getByRole("button", { name: "9pm" }).click();
await page.getByText("Understood: 9pm.").waitFor();

// Rich formatting: a pasted stat block is stored and shown as tables.
await box.fill(FRANK);
await box.press("Enter");
await page.locator(".chat .rich strong").filter({ hasText: "level 1 to 3" }).waitFor();
await page.locator(".action .link").filter({ hasText: "Francis Parker King" }).click();
await page.locator(".card.open table").nth(1).waitFor();
assert.equal(await page.locator(".card.open table").first().locator("tr").count(), 4);
await shot("9-rich.png");
await page.locator(".card.open").getByRole("button", { name: "Archive" }).click(); // keep later steps' counts unchanged
await page.locator(".card.open").waitFor({ state: "detached" });

// Today: Petunia's note plus the day's picks.
await tab("Home");
await page.getByText("Good morning. You have been busy").waitFor();
await page.getByRole("region", { name: "Petunia's note" }).waitFor();
for (const name of ["Today", "Focus", "Writing progress", "From the Advisor", "Weather", "News"]) await page.getByRole("region", { name, exact: true }).waitFor();
await page.waitForTimeout(400); // let the tab transition finish
await shot("7-today.png");
await tab("Apps");
await page.locator(".apps").getByRole("button", { name: "Open Steam" }).waitFor();

// Calendar and tasks. Tasks work before Google is connected.
await tab("Calendar");
await page.getByText("Google Calendar isn't connected").waitFor();
await page.getByLabel("Add a task").fill("Buy stamps");
await page.getByLabel("Add a task").press("Enter");
const tasksPanel = page.getByRole("region", { name: "Tasks" });
await tasksPanel.getByText("Buy stamps").waitFor();
await box.fill("dentist tuesday at 3, remind me 2 hours before to get lunch");
await box.press("Enter");
await page.getByText(/Google Calendar isn't connected, so I couldn't book it/).waitFor();
await tasksPanel.getByText("Get lunch before the dentist").waitFor();
await page.locator(".action").filter({ hasText: "Added task: Get lunch before the dentist" }).last().getByRole("button", { name: "Undo" }).click();
await page.waitForFunction(() => !document.querySelector(".cal-side").textContent.includes("Get lunch"));
// Connect Google (the stand-in "clicks Allow"), then the same request books the event too.
await page.getByRole("button", { name: "Connect in Settings" }).click();
await page.getByRole("button", { name: "Sign in with Google instead" }).click();
await page.getByLabel("Client ID").fill("test-client.apps.googleusercontent.com");
await page.getByLabel("Client secret").fill("wrong-secret");
await page.getByRole("button", { name: "Connect", exact: true }).click();
await page.getByRole("alert").filter({ hasText: "did not recognise the client ID or client secret" }).waitFor();
await page.getByLabel("Client secret").fill("test-secret");
await page.getByRole("button", { name: "Connect", exact: true }).click();
await page.getByRole("dialog").getByText("Connected", { exact: true }).waitFor(); // back on the main settings page
await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
await page.locator(".connect-title").waitFor({ state: "hidden" });
await box.fill("dentist tuesday at 3, remind me 2 hours before to get lunch");
await box.press("Enter");
await page.getByText("Booked the dentist for Tuesday at 3:00 PM").waitFor();
// The month grid shows it on next Tuesday; picking that day shows the details.
const tuesday = page.getByRole("gridcell").filter({ hasText: "Dentist" });
await tuesday.filter({ hasText: "3pm" }).filter({ hasText: "1pm" }).filter({ hasText: "Get lunch before the dentist" }).waitFor();
assert.match(await tuesday.getAttribute("aria-label"), /^Tuesday/);
await tuesday.click();
const agenda = page.getByRole("region", { name: "Selected day" });
await agenda.locator(".agenda-item.event").filter({ hasText: "Dentist" }).filter({ hasText: "3:00 PM" }).waitFor();
const lunch = agenda.locator(".agenda-item.event").filter({ hasText: "Get lunch before the dentist" }).filter({ hasText: "1:00 PM" });
await lunch.filter({ hasText: "To-do" }).waitFor();
// A dated to-do can be ticked off: it stays on Google Calendar, marked done, and can be un-ticked.
await lunch.getByRole("checkbox", { name: "Done: Get lunch before the dentist" }).click();
await lunch.filter({ hasText: "Done" }).waitFor();
await until(() => mock.state.google.events.some((e) => e.summary === "✓ Get lunch before the dentist" && e.extendedProperties.private.done && e.extendedProperties.private.lifehub === "reminder"), "ticked off on Google Calendar");
assert.equal(await agenda.locator(".agenda-item.event").filter({ hasText: "3:00 PM" }).getByRole("checkbox").count(), 0, "an appointment has no tick box");
await shot("39-todo-done.png");
await lunch.getByRole("checkbox").click();
await until(() => mock.state.google.events.some((e) => e.summary === "Get lunch before the dentist" && !e.extendedProperties.private.done), "un-ticked again");
await lunch.filter({ hasText: "To-do" }).waitFor();
// Both are on Google Calendar; the to-do list only keeps things without a date.
assert.deepEqual(mock.state.google.events.map((e) => e.summary).sort(), ["Dentist", "Get lunch before the dentist"]);
assert.equal(await tasksPanel.getByText("Get lunch before the dentist").count(), 0);
await tasksPanel.getByText("Anything with a date goes on your Google Calendar").waitFor();
// Typing into the box with a day picked adds to that day on Google.
await page.getByLabel("Add a task").fill("Pick up dry cleaning");
await page.getByLabel("Add a task").press("Enter");
await agenda.locator(".agenda-item.event").filter({ hasText: "Pick up dry cleaning" }).filter({ hasText: "All day" }).waitFor();
assert.equal(mock.state.google.events.length, 3);
await shot("18-calendar.png");
await tasksPanel.getByLabel("Done: Buy stamps").click(); // finished tasks leave the list
await page.waitForFunction(() => !document.querySelector(".cal-side").textContent.includes("Buy stamps"));
await page.locator(".action").filter({ hasText: "Added to calendar: Dentist" }).last().getByRole("button", { name: "Undo" }).click();
await page.waitForFunction(() => !document.querySelector(".month").textContent.includes("3pm"));
assert.equal(mock.state.google.events.some((e) => e.summary === "Dentist"), false, "undo removes the event from Google");
mock.state.google.events.length = 0;

// The other way to connect: a robot account that the calendar is shared with.
await page.getByRole("button", { name: "Settings" }).click();
await page.getByRole("dialog").getByRole("button", { name: "Disconnect" }).click();
assert.equal(mock.state.google.tokenRequests.length > 0 && await page.getByRole("dialog").getByText("Connected", { exact: true }).count(), 1, "one click must not disconnect");
await page.getByRole("button", { name: "Yes, disconnect" }).click();
await page.getByRole("dialog").getByRole("button", { name: "Connect Google Calendar" }).click();
await page.getByRole("button", { name: "Choose key file" }).click();
await page.getByText("life-hub@test-project.iam.gserviceaccount.com").waitFor();
await page.getByLabel("Your calendar's address").fill("me@example.com");
await page.getByRole("button", { name: "Connect", exact: true }).click();
await page.getByRole("alert").filter({ hasText: "shared with life-hub@test-project.iam.gserviceaccount.com" }).waitFor();
await shot("19-robot.png");
mock.state.google.service.sharedCalendar = "me@example.com"; // "the user shares their calendar"
await page.getByRole("button", { name: "Connect", exact: true }).click();
await page.getByRole("dialog").getByText("Connected to me@example.com").waitFor();
await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
await box.fill("dentist tuesday at 3, remind me 2 hours before to get lunch");
await box.press("Enter");
await page.getByRole("gridcell").filter({ hasText: "3pm" }).click();
await page.getByRole("region", { name: "Selected day" }).locator(".agenda-item.event").filter({ hasText: "3:00 PM" }).click();
await page.getByRole("button", { name: "Delete event" }).waitFor();
assert.equal(mock.state.google.events.length, 2);
await shot("20-month.png");

// Files: browse, preview, search, pin.
await tab("Files");
await page.locator(".frow").filter({ hasText: "taxes-2026.pdf" }).waitFor();
await page.locator(".frow").filter({ hasText: "Stories" }).dblclick();
await page.locator(".frow").filter({ hasText: "ideas.md" }).click();
await page.locator(".preview-text").filter({ hasText: "Mars taqueria" }).waitFor();
await page.locator(".chat-sees").filter({ hasText: "files tab" }).waitFor();
await page.getByRole("button", { name: "Pin folder" }).click();
await page.locator(".sidebar").getByText("Pinned").waitFor();
await page.waitForTimeout(300);
await shot("11-files.png");
await page.getByRole("button", { name: "Up one folder" }).click();
await page.getByLabel("Search files").fill("chapter draft");
await page.locator(".frow").filter({ hasText: "Chapter 7 draft.txt" }).click();
await page.locator(".preview-text").filter({ hasText: "quarry" }).waitFor();
assert.equal(await page.locator(".frow").count(), 1);
await page.getByLabel("Search files").fill("");
await page.locator(".sidebar").getByRole("button", { name: "Stories" }).click();
await page.getByRole("button", { name: "Unpin" }).waitFor();

// Petunia proposes a file plan; nothing moves until it is approved, and it can be undone.
await page.locator(".sidebar").getByRole("button", { name: "Home" }).click();
await page.locator(".frow").filter({ hasText: "taxes-2026.pdf" }).waitFor();
await box.fill("put the pdfs in this folder into a Taxes folder");
await box.press("Enter");
const plan = page.locator(".plan").last();
await plan.getByText("Waiting for your approval").waitFor();
await plan.locator("li").filter({ hasText: "New folder" }).filter({ hasText: "Taxes" }).waitFor();
await plan.locator("li").filter({ hasText: "Move" }).filter({ hasText: "taxes-2026.pdf" }).waitFor();
assert.ok(existsSync(join(filesHome, "taxes-2026.pdf")) && !existsSync(join(filesHome, "Taxes")), "a proposal alone must not touch files");
await shot("12-plan.png");
await plan.getByRole("button", { name: "Approve" }).click();
await plan.getByText("Done", { exact: true }).waitFor();
assert.ok(existsSync(join(filesHome, "Taxes", "taxes-2026.pdf")) && !existsSync(join(filesHome, "taxes-2026.pdf")));
await page.locator(".frow").filter({ hasText: "Taxes" }).first().waitFor(); // the Files tab refreshed by itself
assert.equal(await page.locator(".frow").filter({ hasText: "taxes-2026.pdf" }).count(), 0);
await plan.getByRole("button", { name: "Undo" }).click();
await plan.getByText("Undone", { exact: true }).waitFor();
assert.ok(existsSync(join(filesHome, "taxes-2026.pdf")) && !existsSync(join(filesHome, "Taxes")));
await page.locator(".frow").filter({ hasText: "taxes-2026.pdf" }).waitFor();

// Reading inside files: a Scrivener project previews as its outline, and Petunia can read the manuscript.
await page.locator(".frow").filter({ hasText: "Stories" }).dblclick();
await page.locator(".frow").filter({ hasText: "Rock Hero.scriv" }).click();
await page.locator(".preview-text").filter({ hasText: "The Quarry" }).waitFor();
await box.fill("what does my scrivener project say so far?");
await box.press("Enter");
await page.locator(".msg.assistant").filter({ hasText: "Frank found the glowing rock in the quarry. He pocketed it" }).waitFor({ timeout: 8000 }).catch(async (e) => { console.log(await page.locator(".msg").allInnerTexts().then((t) => t.slice(-3))); throw e; });
await page.locator(".msg.assistant").last().getByText("Read Rock Hero.scriv: Manuscript").waitFor();
assert.equal(readFileSync(join(scriv, "Files", "Data", "D1", "content.rtf"), "utf8"), scrivBefore, "reading must not change the project");
await shot("23-read-scrivener.png");
await tab("Memory");
await page.locator(".sidebar").getByText("Everything").click();

// Petunia can be tucked away and brought back.
await page.getByRole("button", { name: "Petunia", exact: true }).click();
await page.locator(".chat").waitFor({ state: "detached" });
await page.keyboard.press("Control+.");
await page.locator(".chat").waitFor();

// The search box finds it by meaning, too.
await page.getByPlaceholder(/Search everything/).fill("planet");
await page.locator(".card").filter({ hasText: "teleported to mars" }).first().waitFor();

// Restart: everything persisted, the key included.
// New chat: the old messages stay on screen, but Petunia is sent only what is said afterwards.
await page.getByRole("button", { name: "New chat" }).click();
await page.getByRole("separator").filter({ hasText: "New chat" }).waitFor();
await box.fill("hello again");
await box.press("Enter");
await page.locator(".msg.assistant").last().waitFor();
await page.waitForFunction(() => !document.querySelector(".thinking"));
const lastAsk = mock.requests.filter((r) => r.url === "/v1/responses").at(-1).body.input;
assert.deepEqual(lastAsk.map((i) => i.content), ["hello again"], "a new chat must not carry earlier messages");
assert.ok(await page.locator(".msg").count() > 4, "earlier messages are still shown");
await shot("17-newchat.png");

// Focus timer. (A "minute" lasts 1.5 seconds in this test, and there is one screen, so the timer floats in a corner.)
await tab("Focus");
await page.getByRole("button", { name: "+ Add a project" }).click();
await page.getByLabel("Name").fill("Fox novel");
await page.getByRole("button", { name: "Choose program" }).click();
await page.getByText("Opens Scrivener", { exact: true }).waitFor();
await page.getByRole("button", { name: "Add", exact: true }).click();
await page.getByRole("radio", { name: /Fox novel/ }).click();
await page.getByText("Opens Scrivener when you start").waitFor();
await page.getByLabel("Minutes").fill("2");
await shot("21-focus.png");
const timerOpens = app.waitForEvent("window");
await page.getByRole("button", { name: "Start 2 min on Fox novel" }).click();
const timerWin = await timerOpens;
await timerWin.getByRole("timer").filter({ hasText: /^0:0\d$/ }).waitFor();
await timerWin.getByText("Fox novel").waitFor();
await page.getByRole("timer", { name: "Time left" }).waitFor();
assert.equal((await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => w.getTitle() === "Focus").map((w) => [w.isAlwaysOnTop(), w.getBounds().width < 300]))).join(), "true,true");
if (shots) await timerWin.screenshot({ path: join(shots, "22-focus-timer.png") });
// Time runs out: it says Done, fades away by itself, and the session is logged as completed.
await timerWin.getByRole("timer").filter({ hasText: "Done" }).waitFor();
await timerWin.waitForEvent("close");
const log = page.getByRole("complementary", { name: "Focus history" });
await log.getByText("2 min · completed").waitFor();
// Abort from the little window ends it at once.
const timerOpens2 = app.waitForEvent("window");
await page.getByRole("radio", { name: /Fox novel/ }).click();
await page.getByLabel("Minutes").fill("60");
await page.getByRole("button", { name: "Start 1 h on Fox novel" }).click();
const timerWin2 = await timerOpens2;
await timerWin2.getByRole("button", { name: "Abort" }).click();
await log.getByText(/stopped after 1 min of 1 h/).waitFor();
assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => w.getTitle() === "Focus").length), 0);

// Petunia can start a focus session when asked.
const timerOpens3 = app.waitForEvent("window");
await box.fill("start a focus session on the fox novel for 2 minutes");
await box.press("Enter");
const timerWin3 = await timerOpens3;
await timerWin3.getByText("Fox novel").waitFor();
await page.locator(".msg.assistant").filter({ hasText: "Started 2 minutes of focus on Fox novel" }).waitFor();
await timerWin3.waitForEvent("close");
await log.getByText("2 min · completed").nth(1).waitFor();

// Staff: the Advisor reviews the week on request, and the report is kept.
await tab("Staff");
await page.getByText("Next review:").waitFor();
await page.getByLabel("Day of the weekly review").selectOption("Friday");
await page.getByText(/Next review: Fri/).waitFor();
await page.getByRole("button", { name: "Review my week now" }).click();
const reportView = page.getByRole("article", { name: "Report" });
await reportView.getByRole("heading", { name: /Weekly review/ }).waitFor();
await reportView.getByText(/Focus time: \d+ minutes/).waitFor();
await reportView.getByText("Book one 45 minute focus session on the Fox novel.").waitFor();
await shot("24-staff-report.png");
await page.getByRole("button", { name: "← All reports" }).click();
await page.getByRole("region", { name: "Reports" }).getByRole("button", { name: /Weekly review/ }).waitFor();
// The Editor reads a file handed over from the Files tab.
await tab("Files");
await page.locator(".frow").filter({ hasText: "Stories" }).dblclick();
await page.locator(".frow").filter({ hasText: "Fox novel" }).dblclick();
await page.locator(".frow").filter({ hasText: "Chapter 7 draft.txt" }).click();
await page.getByRole("button", { name: "Ask the Editor" }).click();
await page.getByText("Chapter 7 draft.txt", { exact: false }).first().waitFor();
await page.getByLabel("What should the Editor look at?").fill("Is the opening strong?");
await page.getByRole("region", { name: "Editor" }).getByRole("button", { name: "Ask the Editor" }).click();
await reportView.getByRole("heading", { name: "Editor's notes: Chapter 7 draft.txt" }).waitFor();
await reportView.getByText("You asked: Is the opening strong?").waitFor();
await reportView.getByText(/The line "Frank leveled up from 1/).waitFor();
await page.getByRole("button", { name: "← All reports" }).click();
await shot("25-staff.png");
// Petunia is the front desk: asking her brings the Advisor's report into the chat.
await box.fill("how was my week?");
await box.press("Enter");
await page.locator(".msg.assistant").filter({ hasText: "The report is in: Weekly review" }).waitFor();
await page.locator(".report-card").last().getByText("Book one 45 minute focus session").waitFor();
assert.equal(await page.getByRole("region", { name: "Reports" }).getByRole("button").count(), 3);
await page.getByRole("region", { name: "Reports" }).getByRole("button").first().click();
await page.getByRole("button", { name: "Delete report" }).click();
await page.getByRole("region", { name: "Reports" }).getByRole("button").first().waitFor();
assert.equal(await page.getByRole("region", { name: "Reports" }).getByRole("button").count(), 2);

// The Researcher: searches the web (through the model service), files a sourced report, and it can be kept as a memory.
await page.getByRole("region", { name: "Researcher" }).getByRole("button", { name: /Researcher/ }).first().click(); // open its line
await page.getByLabel("What should the Researcher look into?").fill("how lighthouses work");
await page.getByRole("region", { name: "Researcher" }).getByRole("button", { name: "Ask the Researcher" }).click();
await reportView.getByRole("heading", { name: "Research: how lighthouses work" }).waitFor();
await reportView.getByRole("link", { name: "Lighthouse Society" }).waitFor();
await reportView.getByRole("link", { name: "Lamp history" }).waitFor(); // a cited page the text did not list is added under Sources
assert.equal(await reportView.getByRole("link", { name: "Fresnel lenses" }).count(), 0, "a source already linked is not listed twice");
await shot("32-researcher.png");
await reportView.getByRole("button", { name: "Save to memory" }).click();
await reportView.getByText("Saved to memory").waitFor();
await page.getByRole("button", { name: "← All reports" }).click();
await box.fill("research why the sea is salty");
await box.press("Enter");
await page.locator(".msg.assistant").filter({ hasText: "The report is in: Research: why the sea is salty" }).waitFor();
await tab("Memory");
await page.locator(".sidebar").getByRole("button", { name: /research/i }).click();

// The Planner: a plan plus suggestions that are only added when ticked and confirmed.
await tab("Staff");
await page.getByRole("region", { name: "Planner" }).getByRole("button", { name: /Planner/ }).first().click();
await page.getByLabel("What should the Planner plan?").fill("finishing chapter 8");
await page.getByRole("region", { name: "Planner" }).getByRole("button", { name: "Ask the Planner" }).click();
// It asks before it plans, and what it asks comes from the calendar.
const questions = page.getByLabel("The Planner's questions");
await questions.getByText("How long should each writing session be?").waitFor();
await questions.getByText("Saturday already has Dinner with Sam. Skip that evening?").waitFor();
assert.equal(await page.getByRole("heading", { name: "Plan: finishing chapter 8" }).count(), 0, "no plan before the questions are answered");
await shot("35-planner-questions.png");
await questions.getByLabel("Your answers").fill("An hour. Yes, skip Saturday evening.");
await questions.getByRole("button", { name: "Answer", exact: true }).click();
await reportView.getByRole("heading", { name: "Plan: finishing chapter 8" }).waitFor();
const suggested = reportView.getByRole("region", { name: "Suggested by the Planner" });
await suggested.getByText("Write chapter 8").waitFor();
assert.equal(await suggested.getByRole("checkbox").count(), 3);
await suggested.getByRole("checkbox").nth(2).uncheck(); // not the index cards
await shot("34-planner.png");
await suggested.getByRole("button", { name: "Add 2 to my tasks and calendar" }).click();
await suggested.getByText("Added").first().waitFor();
assert.equal(await suggested.getByText("Added", { exact: true }).count(), 2);
await suggested.getByRole("button", { name: "Tick something to add" }).waitFor();
await suggested.getByRole("checkbox").nth(2).check();
await suggested.getByRole("button", { name: "Add 1 to my tasks" }).waitFor(); // the unticked one is still on offer
await suggested.getByRole("checkbox").nth(2).uncheck();
// Asking for a change rewrites the plan: what was added stays, the rest is replaced.
await reportView.getByLabel("Ask the Planner for changes").fill("Move it to mornings");
await reportView.getByRole("button", { name: "Change the plan" }).click();
await suggested.getByText("Write chapter 8 (morning)").waitFor();
assert.equal(await suggested.getByText("Buy index cards").count(), 0, "suggestions that were not added are replaced");
assert.equal(await suggested.getByText("Added", { exact: true }).count(), 2);
assert.equal(await suggested.getByRole("checkbox").count(), 3, "two added, one new");
await shot("36-planner-changed.png");
await page.getByRole("button", { name: "← All reports" }).click();
await page.getByRole("region", { name: "Reports" }).getByText("Plan: finishing chapter 8").first().waitFor();
assert.equal(await page.getByRole("region", { name: "Reports" }).getByText("Plan: finishing chapter 8").count(), 1, "a changed plan is still one report");
// Through Petunia: she passes the Planner's questions on, then the answers back.
await box.fill("plan my week around daily writing");
await box.press("Enter");
await page.locator(".msg.assistant").filter({ hasText: "How long should each writing session be?" }).waitFor();
await box.fill("my answers: an hour, mornings are fine");
await box.press("Enter");
await page.locator(".msg.assistant").filter({ hasText: "The report is in: Plan: my week around daily writing" }).waitFor();
assert.ok(JSON.stringify(mock.state).includes("Write chapter 8") && JSON.stringify(mock.state).includes("Outline chapter 8") && !JSON.stringify(mock.state).includes("index cards"), "the ticked suggestions went to Google Calendar, the unticked one did not");

// Reminders ring in Life Hub: a pop-up with Done and Snooze, and a Windows notification.
await page.evaluate(() => window.lifehub.invoke("settings:set", { quietFrom: "00:00", quietTo: "00:00", goalHour: 0 })); // the test may run at night
await tab("Calendar");
const pad = (n) => String(n).padStart(2, "0");
const localStamp = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const setReminder = async (title, when, repeat) => {
  await page.getByRole("button", { name: "+ Reminder at a time" }).click();
  const form = page.getByRole("group", { name: "New reminder" });
  await form.getByLabel("Remind me to").fill(title);
  await form.getByLabel("Reminder time").fill(localStamp(when));
  if (repeat) await form.getByLabel("Repeats").selectOption(repeat);
  await form.getByRole("button", { name: "Set reminder" }).click();
  await form.waitFor({ state: "hidden" });
};
await setReminder("Stretch your legs", new Date(Date.now() - 60_000));
const pingStack = page.getByRole("complementary", { name: "Reminders" });
const stretch = pingStack.getByRole("group", { name: "Stretch your legs" });
await stretch.waitFor();
await until(async () => (await app.evaluate(() => globalThis.lifehubToasts ?? [])).includes("Stretch your legs"), "a Windows notification went out too");
await shot("37-ping.png");
await stretch.getByRole("button", { name: "Snooze" }).click();
await stretch.getByRole("button", { name: "10 minutes" }).click();
await stretch.waitFor({ state: "hidden" }); // gone until its new time
// One that came due while Life Hub was not looking is shown as missed.
await setReminder("Water the plants", new Date(Date.now() - 20 * 60_000), "weekly");
await pingStack.getByText("While you were away").waitFor();
const plants = pingStack.getByRole("group", { name: "Water the plants" });
await plants.getByRole("button", { name: "Done" }).click();
await plants.waitFor({ state: "hidden" });
await page.waitForTimeout(1600);
assert.equal(await pingStack.count(), 0, "a reminder that was dealt with does not ring again");
assert.ok(mock.state && JSON.stringify(mock.state).includes("RRULE:FREQ=WEEKLY"), "a repeating reminder is one repeating event on Google Calendar");

// Goals: a habit counted by hand, a deadline goal in steps, and pings when they are met.
await tab("Goals");
const goalsPage = page.locator(".goals");
await goalsPage.getByRole("button", { name: "New goal" }).click();
const newGoal = goalsPage.getByRole("region", { name: "New goal" });
await newGoal.getByLabel("What is the goal?").fill("Run 2 times a week");
await newGoal.getByLabel("How is it counted?").selectOption("count");
await newGoal.getByLabel("Target").fill("2");
await newGoal.getByRole("button", { name: "Save goal" }).click();
const run = goalsPage.getByRole("region", { name: "Run 2 times a week" });
await run.getByText("0 of 2 times this week").waitFor();
await run.getByRole("button", { name: "Log one: Run 2 times a week" }).click();
await run.getByText("1 of 2 times this week").waitFor();
await run.getByRole("button", { name: "Log one: Run 2 times a week" }).click();
await run.getByText("Met", { exact: true }).waitFor();
const metPing = pingStack.getByRole("group", { name: "Goal met this week: Run 2 times a week" });
await metPing.waitFor();
await goalsPage.getByRole("button", { name: "New goal" }).click();
await newGoal.getByLabel("What is the goal?").fill("Finish chapter 8");
await newGoal.getByLabel("Something to reach by a date").check();
await newGoal.getByLabel("How is it counted?").selectOption("steps");
await newGoal.getByLabel("Deadline").fill(localStamp(new Date(Date.now() + 20 * 86_400_000)).slice(0, 10));
await newGoal.getByRole("button", { name: "Save goal" }).click();
const chapter = goalsPage.getByRole("region", { name: "Finish chapter 8" });
await chapter.getByText("No steps yet · 20 days left").waitFor();
for (const s of ["Outline", "Write it"]) {
  await chapter.getByLabel("Add a step to Finish chapter 8").fill(s);
  await chapter.getByLabel("Add a step to Finish chapter 8").press("Enter");
  await chapter.getByText(s, { exact: true }).waitFor();
}
await chapter.getByRole("checkbox", { name: "Outline" }).click();
await chapter.getByText("1 of 2 steps · 20 days left").waitFor();
await shot("38-goals.png");
await metPing.getByRole("button", { name: "OK" }).click();
await metPing.waitFor({ state: "hidden" });
await chapter.getByRole("checkbox", { name: "Write it" }).click();
await pingStack.getByRole("group", { name: "Goal reached: Finish chapter 8" }).getByRole("button", { name: "OK" }).click();
await chapter.waitFor({ state: "hidden" }); // finished goals leave the list
await goalsPage.getByRole("button", { name: "Show finished goals" }).click();
await chapter.getByText("Finished", { exact: true }).waitFor();
await goalsPage.getByRole("button", { name: "Hide finished goals" }).click();
// Petunia sets goals and sees how they are going; a repeating reminder is one thing, not many.
await box.fill("goal: write 5 hours a week");
await box.press("Enter");
await page.locator(".msg.assistant").filter({ hasText: "Goal set: write 5 hours a week (" }).waitFor();
await goalsPage.getByRole("region", { name: "write 5 hours a week" }).getByText(/of 5 h this week/).waitFor();
await box.fill("how are my goals");
await box.press("Enter");
await page.locator(".msg.assistant").filter({ hasText: "You have 2 goals: Run 2 times a week, met; write 5 hours a week" }).waitFor();
await box.fill("remind me every monday to take the bins out");
await box.press("Enter");
await until(() => (JSON.stringify(mock.state).match(/Take the bins out/g) ?? []).length === 1, "one repeating event for the bins");

// Apps tab: installed programs, search, open, pin.
await tab("Apps");
const apps = page.locator(".apps");
await apps.getByRole("region", { name: "All programs" }).getByRole("button", { name: "Open Steam" }).waitFor();
assert.equal(await apps.getByRole("button", { name: /^Open / }).count(), 3, "the uninstaller is left out");
await apps.getByLabel("Search programs").fill("scr");
await apps.getByText("1 found").waitFor();
await apps.getByLabel("Search programs").press("Enter");
await apps.getByText("Starting Scrivener 3…").waitFor();
assert.deepEqual(await app.evaluate(() => globalThis.lifehubLaunched.slice()), ["Scrivener 3"]);
await apps.getByLabel("Search programs").fill("");
await apps.getByRole("region", { name: "Recently opened" }).getByRole("button", { name: "Open Scrivener 3" }).waitFor();
await apps.getByRole("button", { name: "Pin Steam" }).click();
await apps.getByRole("region", { name: "Pinned" }).getByRole("button", { name: "Open Steam" }).waitFor();
await shot("33-apps.png");
await tab("Staff");

// Home: widgets filled from the rest of the app, then rearranged in edit mode.
await tab("Home");
const widget = (name) => page.getByRole("region", { name, exact: true });
await widget("Today").getByText(/Nothing on today|Open calendar/).first().waitFor();
await widget("Focus").getByRole("button", { name: /^Start .+ on Fox novel$/ }).waitFor();
await widget("From the Advisor").getByText("Book one 45 minute focus session on the Fox novel.").waitFor();
await widget("From the Advisor").getByText("Focus time:").waitFor({ state: "detached" }); // only the suggestions, not the whole review
// Weather: nothing is fetched until a place is chosen.
assert.equal(mock.hits.filter((u) => u.startsWith("/weather/")).length, 0);
await widget("Weather").getByLabel("Town or city").fill("Portland");
await widget("Weather").getByRole("button", { name: "Find" }).click();
await widget("Weather").getByRole("button", { name: /Portland.*Oregon/ }).click();
await widget("Weather").getByText("42°").waitFor();
await widget("Weather").getByText("Light rain").waitFor();
await widget("Weather").getByText("Portland, Oregon").waitFor();
// News: suggestions include local news for that place; a feed added by address shows its headlines.
await widget("News").getByText("Local news: Portland, Oregon").waitFor();
const site = mock.url.replace(/\/v1$/, "");
await widget("News").getByRole("group", { name: "Suggested: PC gaming" }).getByRole("button", { name: "+ PC Gamer" }).waitFor();
await widget("News").getByLabel("Feed address").fill(site + "/feed.xml");
await widget("News").getByLabel("Topic for this feed").fill("Local");
await widget("News").getByRole("button", { name: "Add", exact: true }).click();
await widget("News").getByRole("button", { name: /Quarry reopens after 10 years/ }).waitFor();
await widget("News").getByText(/Quarry Town Gazette · 1 h ago/).waitFor();
// A second feed under another topic: tabs appear and filter the headlines.
await widget("News").getByRole("button", { name: "Feeds" }).click();
await widget("News").getByRole("group", { name: "Your feeds: Local" }).getByText("Quarry Town Gazette").waitFor();
await widget("News").getByLabel("Feed address").fill(site + "/games.xml");
await widget("News").getByLabel("Topic for this feed").fill("PC gaming");
await widget("News").getByRole("button", { name: "Add", exact: true }).click();
await widget("News").getByRole("button", { name: "Show headlines →" }).click();
await widget("News").getByRole("tab", { name: "All" }).waitFor();
assert.equal(await widget("News").locator(".w-story").count(), 3);
await widget("News").getByRole("tab", { name: "PC gaming" }).click();
assert.deepEqual(await widget("News").locator(".w-story-title").allInnerTexts(), ["New chess engine beats old chess engine"]);
await widget("News").getByRole("tab", { name: "Local" }).click();
assert.equal(await widget("News").locator(".w-story").count(), 2);
// A headline opens inside Life Hub, in a locked-down reader laid over the frame.
const readerInfo = () => app.evaluate(({ BrowserWindow }) => {
  const win = BrowserWindow.getAllWindows().find((w) => w.getTitle() === "Life Hub");
  const view = win.contentView.children.find((c) => c.webContents && c.webContents !== win.webContents);
  return view ? { url: view.webContents.getURL(), title: view.webContents.getTitle(), bounds: view.getBounds(), sandboxed: view.webContents.getLastWebPreferences().sandbox, node: view.webContents.getLastWebPreferences().nodeIntegration } : null;
});
assert.equal(await readerInfo(), null);
await widget("News").getByRole("button", { name: /Quarry reopens after 10 years/ }).click();
const readerBox = page.getByRole("dialog", { name: "Reader" });
await readerBox.getByText("Story: quarry").waitFor();
let info = await readerInfo();
assert.ok(info.url.endsWith("/article/quarry") && info.sandboxed === true && info.node === false, JSON.stringify(info));
const frameBox = await page.locator(".reader-frame").boundingBox();
assert.ok(Math.abs(info.bounds.x - frameBox.x) < 2 && Math.abs(info.bounds.width - frameBox.width) < 2 && info.bounds.height > 300, "the page sits exactly in its frame");
const inReader = (js) => app.evaluate(({ BrowserWindow }, code) => {
  const win = BrowserWindow.getAllWindows().find((w) => w.getTitle() === "Life Hub");
  return win.contentView.children.find((c) => c.webContents && c.webContents !== win.webContents).webContents.executeJavaScript(code, true);
}, js);
assert.equal(await inReader("typeof window.lifehub + typeof require"), "undefinedundefined", "pages get no access to the app");
await inReader("document.getElementById('bad').click()"); // not a web address: refused
await inReader("document.getElementById('next').click()");
await readerBox.getByText("Story: followup").waitFor();
await readerBox.getByRole("button", { name: "Back" }).click();
await readerBox.getByText("Story: quarry").waitFor();
// Ads: the ad script was never fetched, the ad box is hidden, and the bar says so.
assert.ok(!mock.hits.includes("/ads/banner-ad.js"), "the ad script must not be fetched");
await readerBox.getByText("1 blocked").waitFor();
await page.waitForFunction(() => true);
for (let i = 0; i < 40 && (await inReader("getComputedStyle(document.getElementById('adbox')).display")) !== "none"; i++) await new Promise((r) => setTimeout(r, 100));
assert.equal(await inReader("getComputedStyle(document.getElementById('adbox')).display"), "none");
assert.equal(await inReader("getComputedStyle(document.documentElement).filter"), "none");
await shot("28-reader.png");
await readerBox.getByRole("button", { name: "Close" }).click();
await readerBox.waitFor({ state: "detached" });
assert.equal(await readerInfo(), null);
await widget("News").getByRole("tab", { name: "All" }).click();
// Writing progress: the Scrivener manuscript's words (14), tracked from today.
await widget("Writing progress").getByRole("button", { name: "Choose what to track →" }).click();
await widget("Writing progress").getByText("Rock Hero").waitFor();
await widget("Writing progress").getByText("14 words").waitFor();
await widget("Writing progress").getByText("Tracking starts today").waitFor();
await shot("26-home.png");
// Edit mode: add a widget, move one, resize one, remove one.
const layoutNow = () => page.evaluate(() => window.lifehub.invoke("home:get").then((r) => Object.fromEntries(r.value.layout.map((l) => [l.i, l]))));
const before = await layoutNow();
await page.getByRole("button", { name: "Edit home" }).click();
await page.getByRole("button", { name: "Add a widget" }).click();
await page.getByRole("menuitem", { name: /Recently touched/ }).click();
await widget("Recently touched").getByText("Mars book").waitFor();
const grab = async (locator, dx, dy) => {
  const b = await locator.boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2 + dx / 2, b.y + b.height / 2 + dy / 2, { steps: 6 });
  await page.mouse.move(b.x + b.width / 2 + dx, b.y + b.height / 2 + dy, { steps: 6 });
  await page.mouse.up();
};
await widget("Today").locator(".react-resizable-handle").scrollIntoViewIfNeeded();
await grab(widget("Today").locator(".react-resizable-handle"), 0, -120);
await page.waitForFunction((h) => window.lifehub.invoke("home:get").then((r) => r.value.layout.find((l) => l.i === "today").h < h), before.today.h);
await widget("Weather").locator(".widget-head h2").scrollIntoViewIfNeeded();
await grab(widget("Weather").locator(".widget-head h2"), -500, 0);
await page.waitForFunction((x) => window.lifehub.invoke("home:get").then((r) => r.value.layout.find((l) => l.i === "weather").x < x), before.weather.x);
await page.getByRole("button", { name: "Remove Petunia's note" }).click();
await widget("Petunia's note").waitFor({ state: "detached" });
await shot("27-home-edit.png");
await page.getByRole("button", { name: "Done" }).click();
await page.getByRole("button", { name: "Edit home" }).waitFor();
const after = await layoutNow();
assert.ok(after.recent && !after.note && after.today.h < before.today.h && after.weather.x < before.weather.x, "the new arrangement is saved");
// Outside edit mode nothing can be dragged.
await grab(widget("Weather").locator(".widget-head h2"), 300, 0);
assert.deepEqual(await layoutNow(), after);

// Dictation: speak, stop, and the words land in the message box (not sent until you choose to).
await box.fill("Note:");
await page.getByRole("button", { name: "Dictate" }).click();
await page.getByRole("button", { name: "Stop dictation" }).waitFor();
await page.waitForTimeout(1200);
await page.getByRole("button", { name: "Stop dictation" }).click();
await page.waitForFunction(() => document.querySelector(".composer textarea").value === "Note: remind me to water the ferns");
assert.ok(mock.requests.some((r) => r.url === "/v1/audio/transcriptions" && r.auth === "Bearer test-key" && r.body.bytes > 800));
await box.fill("");

// Apps strip: shows what is open (minus Windows' own background windows) and switches on click.
const strip = page.getByRole("navigation", { name: "Open programs" });
await strip.getByRole("button", { name: "Inbox - Google Chrome" }).click();
assert.equal(await strip.getByRole("button").count(), 4); // both Opera windows are there
assert.equal(await strip.getByRole("alert").count(), 0);
await strip.getByRole("button", { name: "notes.txt - Notepad" }).click();
await strip.getByRole("alert").filter({ hasText: "no longer open" }).waitFor();
await shot("16-strip.png");
// Icons only: one icon per program; a program with two windows offers both.
await page.getByRole("button", { name: "Settings" }).click();
await page.getByLabel(/Show open programs as icons only/).check();
await page.getByRole("dialog").getByRole("button", { name: "Close" }).first().click();
await strip.getByRole("button", { name: "Inbox - Google Chrome" }).waitFor();
assert.equal(await strip.getByRole("button").count(), 3);
assert.equal(await strip.locator(".strip-title").count(), 0);
await strip.getByRole("button", { name: "opera: 2 windows" }).click();
await strip.getByRole("menuitem", { name: "YouTube - Opera" }).waitFor();
await shot("29-strip-icons.png");
await strip.getByRole("menuitem", { name: "Gmail - Opera" }).click();
await strip.getByRole("menu").waitFor({ state: "detached" });
assert.equal((await app.evaluate(() => globalThis.lifehubActivated)).at(-1), 502, "the chosen window, not just the program");
await strip.getByRole("button", { name: "opera: 2 windows" }).click();
await page.keyboard.press("Escape");
await strip.getByRole("menu").waitFor({ state: "detached" });

// Reader settings: dark mode darkens a light page; ad blocking can be switched off.
await page.getByRole("button", { name: "Settings" }).click();
await page.getByLabel(/Dark mode/).check();
await page.getByLabel("Block ads and trackers").uncheck();
await page.getByRole("dialog").getByRole("button", { name: "Close" }).first().click();
await tab("Home");
await widget("News").getByRole("button", { name: /Quarry reopens after 10 years/ }).click();
await readerBox.getByText("Story: quarry").waitFor();
for (let i = 0; i < 40 && !/invert/.test(await inReader("getComputedStyle(document.documentElement).filter")); i++) await new Promise((r) => setTimeout(r, 100));
assert.match(await inReader("getComputedStyle(document.documentElement).filter"), /invert/);
assert.equal(await inReader("getComputedStyle(document.getElementById('adbox')).display"), "block");
assert.ok(mock.hits.includes("/ads/banner-ad.js"), "with blocking off the page loads as it is");
assert.equal(await readerBox.getByText(/blocked/).count(), 0);
await readerBox.getByRole("button", { name: "Close" }).click();
await readerBox.waitFor({ state: "detached" });
await page.getByRole("button", { name: "Settings" }).click();
await page.getByLabel("Block ads and trackers").check();
await page.getByLabel(/Dark mode/).uncheck();

// Filling the screen: F11 covers the whole display (one pixel taller, so Windows does not treat it as true full screen) and returns.
const fill = () => app.evaluate(({ BrowserWindow, screen }) => {
  const w = BrowserWindow.getAllWindows().find((x) => x.getTitle() === "Life Hub");
  return { win: w.getBounds(), display: screen.getDisplayMatching(w.getBounds()).bounds, full: w.isFullScreen(), resizable: w.isResizable() };
});
await page.evaluate(() => window.lifehub.invoke("window:toggleFullscreen"));
let f = await fill();
for (let i = 0; i < 30 && f.resizable; i++) { await new Promise((r) => setTimeout(r, 100)); f = await fill(); }
assert.ok(!f.full && !f.resizable && f.win.x === f.display.x && f.win.y === f.display.y && f.win.width === f.display.width && f.win.height >= f.display.height, JSON.stringify(f));
await page.evaluate(() => window.lifehub.invoke("window:toggleFullscreen"));
f = await fill();
for (let i = 0; i < 30 && !f.resizable; i++) { await new Promise((r) => setTimeout(r, 100)); f = await fill(); }
assert.ok(!f.full && f.resizable && f.win.width < f.display.width, JSON.stringify(f));
assert.equal(await page.getByLabel(/Use classic full screen/).isChecked(), false);
// Backdrop mode: a trial that reverts by itself unless kept; the shortcut lifts Life Hub instead of hiding it.
const windowsLog = () => app.evaluate(() => globalThis.lifehubBackdrop.filter((x) => x !== "keep"));
await page.getByLabel(/Backdrop mode/).check();
const trial = page.getByRole("alertdialog", { name: "Keep backdrop mode?" });
await trial.waitFor();
await until(async () => (await windowsLog()).join() === "pin,hide", "taskbar hidden");
await shot("30-backdrop-trial.png");
await trial.waitFor({ state: "detached", timeout: 8000 }); // nobody pressed Keep: it switches itself off
await until(async () => (await windowsLog()).join() === "pin,hide,release,show", "reverted by itself");
await page.getByText("Backdrop mode was not confirmed, so it switched itself off.").waitFor();
assert.equal(await page.getByLabel(/Backdrop mode/).isChecked(), false);
await page.getByLabel(/Backdrop mode/).check();
await trial.getByRole("button", { name: "Keep backdrop mode" }).click();
await trial.waitFor({ state: "detached" });
assert.equal(await page.getByLabel(/Backdrop mode/).isChecked(), true);
// Another program comes in front: Life Hub is held where it is. A click on a program in the strip keeps it there; a click elsewhere brings it forward.
const mainWin = (code) => app.evaluate(({ BrowserWindow }, c) => { const w = BrowserWindow.getAllWindows().find((x) => x.getTitle() === "Life Hub"); w.emit(c); }, code);
await mainWin("blur");
await until(async () => (await windowsLog()).at(-1) === "hold", "held when another program is in front");
await mainWin("focus");
await page.evaluate(() => window.lifehub.invoke("backdrop:stay")); // what a click on a strip icon sends
await new Promise((r) => setTimeout(r, 500));
assert.equal((await windowsLog()).at(-1), "hold", "a click on a program leaves Life Hub behind");
await page.getByRole("button", { name: "Life Hub", exact: true }).waitFor();
await page.getByRole("dialog", { name: "Settings" }).getByRole("heading", { name: "Overlay" }).click(); // a click that is not on a program
await until(async () => (await windowsLog()).at(-1) === "lift", "a click elsewhere brings Life Hub forward");
await mainWin("blur");
await mainWin("focus"); // e.g. Alt+Tab: no click at all
await until(async () => (await windowsLog()).filter((x) => x === "lift").length === 2, "switching to Life Hub brings it forward");
await page.getByRole("button", { name: "Bring back the Windows taskbar" }).click();
await page.getByText("The Windows taskbar has been told to show itself.").waitFor();
assert.deepEqual((await windowsLog()).slice(-2), ["show", "show"]);
assert.equal(await page.getByLabel(/Backdrop mode/).isChecked(), false);
// The reader calls itself an ordinary browser.
assert.ok(!/Electron|life-?hub/i.test(mock.agents.at(-1) ?? "x Electron"), mock.agents.at(-1));
await page.getByRole("dialog").getByRole("button", { name: "Close" }).first().click();

// A picture's preview can be blown up over the window and put away by clicking outside it.
await tab("Files");
await page.getByRole("option", { name: /zz-holiday\.png/ }).click();
await page.getByRole("button", { name: "Enlarge picture" }).click();
const big = page.getByRole("dialog", { name: /zz-holiday\.png, enlarged/ });
await big.waitFor();
await shot("31-picture-enlarged.png");
await big.locator("img").click(); // on the picture itself: stays open
await big.waitFor();
await big.locator("img").click({ position: { x: 5, y: 300 } }); // beside it: closes
await big.waitFor({ state: "detached" });

// Right-click menus on the strip are native Windows menus (drawn above every window).
const menuLabels = () => app.evaluate(() => globalThis.lifehubMenu?.labels ?? null);
const menuClick = (label) => app.evaluate((_e, l) => globalThis.lifehubMenu.click(l), label);
const ops = () => app.evaluate(() => globalThis.lifehubWindowOps.slice());
await strip.getByRole("button", { name: "Inbox - Google Chrome" }).click({ button: "right" });
await until(async () => (await menuLabels())?.includes("Switch to"), "menu for one window");
assert.deepEqual(await menuLabels(), ["(Inbox - Google Chrome)", "Switch to"]); // the older window list knows no more about it
await menuClick("Switch to");
await until(async () => (await app.evaluate(() => globalThis.lifehubActivated)).at(-1) === 1001, "switched from the menu");
await strip.getByRole("button", { name: "opera: 2 windows" }).click({ button: "right" });
await until(async () => (await menuLabels())?.some((l) => l.startsWith("Close all")), "menu for a program with two windows");
assert.deepEqual(await menuLabels(), ["(opera (2 windows))", "Gmail - Opera > Switch to", "Gmail - Opera > Minimize", "Gmail - Opera > Maximize", "Gmail - Opera > Close window", "YouTube - Opera > Switch to", "YouTube - Opera > Minimize", "YouTube - Opera > Maximize", "YouTube - Opera > Close window", "Close all 2 windows"]);
await menuClick("YouTube - Opera > Minimize");
await menuClick("Gmail - Opera > Close window");
await until(async () => (await ops()).length === 2, "menu actions ran");
assert.deepEqual(await ops(), ["minimize 501", "close 502"]);
await menuClick("Close all 2 windows");
await until(async () => (await ops()).length === 4, "close all");
assert.deepEqual((await ops()).slice(2), ["close 502", "close 501"]);

// Overlay: shortcuts are saved, quick capture reaches Petunia and the main window updates by itself.
await page.getByRole("button", { name: "Settings" }).click();
assert.equal(await page.getByLabel("Show or hide Life Hub").inputValue(), "Ctrl+Alt+Space");
await page.getByLabel("Show or hide Life Hub").fill("Ctrl+Alt+H");
await page.getByLabel(/^Quick capture/).fill("Ctrl+Alt+H");
await page.getByRole("button", { name: "Save shortcuts" }).click();
await page.getByText("Both shortcuts are the same").waitFor();
await page.getByLabel(/^Quick capture/).fill("Ctrl+Alt+J");
await page.getByRole("button", { name: "Save shortcuts" }).click();
await page.locator(".dialog").getByText("Saved.", { exact: true }).waitFor();
await page.getByLabel("Open Life Hub when Windows starts").check();
await shot("13-overlay-settings.png");
await page.locator(".dialog").getByRole("button", { name: "Close", exact: true }).click();
const captureOpens = app.waitForEvent("window");
await app.evaluate(({ app }) => { app.emit("lifehub:capture"); });
const cap = await captureOpens;
await cap.getByLabel("Quick capture").fill("idea: a lighthouse keeper who collects lost umbrellas");
await cap.getByLabel("Quick capture").press("Enter");
await cap.getByText(/I filed that under/).waitFor();
if (shots) await cap.screenshot({ path: join(shots, "14-capture.png") });
await page.getByText("a lighthouse keeper who collects lost umbrellas").first().waitFor(); // arrived in the main chat without a click
await cap.keyboard.press("Escape");
await cap.waitForTimeout(200);
assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.getTitle() === "Quick capture").isVisible()), false, "Esc hides the capture box");

await app.close();
app = await launch();
page = await app.firstWindow();
await tab("Memory");
await page.locator(".card").filter({ hasText: "teleported to mars" }).first().waitFor();
await page.getByText("Here's what I have").waitFor();
assert.equal(await page.getByRole("dialog").count(), 0, "settings should not reopen once configured");
// The Home arrangement survived the restart.
await tab("Home");
await page.getByRole("region", { name: "Recently touched" }).getByText("Mars book").waitFor();
assert.equal(await page.getByRole("region", { name: "Petunia's note" }).count(), 0);
await page.getByRole("region", { name: "Weather" }).getByText("42°").waitFor();

// Backup and export from Settings.
rmSync(backupDir, { recursive: true, force: true }); // the app may already have made today's automatic backup
await tab("Memory");
await page.getByRole("button", { name: "Settings" }).click();
await page.getByText("No backups yet").waitFor();
await page.getByRole("button", { name: "Back up now" }).click();
await page.getByText("Backed up.").waitFor();
await page.getByText(/1 backup · latest \d{4}-\d{2}-\d{2}/).waitFor();
assert.equal(readdirSync(backupDir).filter((f) => f.endsWith(".db")).length, 1);
await page.getByRole("button", { name: "Export as text files" }).click();
await page.getByText(/Exported \d+ memories as text files/).waitFor();
assert.ok(readdirSync(backupDir).some((f) => f.startsWith("Export ")), "export folder should exist");
await shot("10-backup.png");
await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();

// A dead model service: the words are still kept and the error is readable.
await page.getByRole("button", { name: "Settings" }).click();
await page.getByRole("button", { name: "Open API settings" }).click();
await page.getByLabel("Service address").fill("http://127.0.0.1:9/v1");
await page.getByRole("button", { name: "Save", exact: true }).click();
await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
await page.getByPlaceholder(/Message Petunia/).fill("remember the gate code is 4411");
await page.getByPlaceholder(/Message Petunia/).press("Enter");
await page.getByRole("alert").filter({ hasText: "still saved to your log" }).waitFor();
await page.locator(".sidebar").getByText("Everything").click();
await page.getByPlaceholder(/Search everything/).fill("gate code");
await page.locator(".card.log").filter({ hasText: "4411" }).waitFor();
await shot("4-offline.png");

await app.close();
mock.server.close();
console.log("E2E PASSED");
