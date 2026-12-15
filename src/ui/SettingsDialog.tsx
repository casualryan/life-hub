import { useEffect, useState } from "react";
import { api, type BackupStatus, type CalStatus, type Settings, type UpdateInfo } from "./api.ts";
import { ConnectGoogle } from "./Calendar.tsx";
import { friendly } from "./util.ts";

export function SettingsDialog({ settings, startAt, onClose, onSaved }: { settings: Settings; startAt: "main" | "calendar"; onClose: () => void; onSaved: (s: Settings) => void }) {
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState(settings.model);
  const [baseUrl, setBaseUrl] = useState(settings.baseUrl);
  const [embeddingModel, setEmbeddingModel] = useState(settings.embeddingModel);
  const [dictationModel, setDictationModel] = useState(settings.dictationModel);
  const [startWithWindows, setStartWithWindows] = useState(settings.startWithWindows);
  const [stripIcons, setStripIcons] = useState(settings.stripIcons);
  const [pingSound, setPingSound] = useState(settings.pingSound);
  const [classicFullscreen, setClassicFullscreen] = useState(settings.classicFullscreen);
  const [readerAdblock, setReaderAdblock] = useState(settings.readerAdblock);
  const [readerDark, setReaderDark] = useState(settings.readerDark);
  const [backdropNote, setBackdropNote] = useState<string | null>(null);
  const [backdrop, setBackdrop] = useState(settings.backdrop);
  useEffect(() => setBackdrop(settings.backdrop), [settings.backdrop]); // it can switch itself off
  const [toggleHotkey, setToggleHotkey] = useState(settings.toggleHotkey);
  const [captureHotkey, setCaptureHotkey] = useState(settings.captureHotkey);
  const [overlayNote, setOverlayNote] = useState<{ ok: boolean; text: string } | null>(settings.hotkeyProblem ? { ok: false, text: settings.hotkeyProblem } : null);
  const saveOverlay = async (patch: Partial<Settings>) => {
    const s = await api.setSettings(patch);
    onSaved(s);
    setOverlayNote(s.hotkeyProblem ? { ok: false, text: s.hotkeyProblem } : { ok: true, text: "Saved." });
  };
  // The key and model live on their own page so they can't be changed by accident.
  const [view, setView] = useState<"main" | "api" | "calendar">(startAt === "calendar" ? "calendar" : settings.hasApiKey ? "main" : "api");
  const [cal, setCal] = useState<CalStatus | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  useEffect(() => {
    api.calStatus().then(setCal);
  }, []);
  const calChanged = (s: CalStatus) => {
    setCal(s);
    onSaved(settings); // refreshes the rest of the app
    if (s.connected) setView("main");
  };
  const [update, setUpdate] = useState<UpdateInfo | null>(null);
  const [updateNote, setUpdateNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [updateBusy, setUpdateBusy] = useState<"" | "check" | "install">("");
  const [progress, setProgress] = useState(0);
  useEffect(() => window.lifehub.on("update:progress", (p: number) => setProgress(p)), []);
  const checkUpdate = async () => {
    setUpdateBusy("check");
    setUpdateNote(null);
    setUpdate(null);
    try {
      const u = await api.updateCheck();
      setUpdate(u);
      if (!u.available) setUpdateNote({ ok: true, text: `You have the newest version (${u.current}).` });
    } catch (e) {
      setUpdateNote({ ok: false, text: (e as Error).message });
    }
    setUpdateBusy("");
  };
  const installUpdate = async () => {
    setUpdateBusy("install");
    setUpdateNote(null);
    setProgress(0);
    try {
      const r = await api.updateInstall();
      setUpdateNote({ ok: true, text: r.started ? "Downloaded. Life Hub will close, update and reopen in a moment." : `Downloaded to ${r.installer}.` });
      if (!r.started) setUpdateBusy("");
    } catch (e) {
      setUpdateNote({ ok: false, text: (e as Error).message });
      setUpdateBusy("");
    }
  };
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [backup, setBackup] = useState<BackupStatus | null>(null);
  const [backupNote, setBackupNote] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    api.backupStatus().then(setBackup);
  }, []);

  const backupAct = async (fn: () => Promise<string | void>) => {
    setBackupNote(null);
    try {
      const text = await fn();
      if (text) setBackupNote({ ok: true, text });
    } catch (e) {
      setBackupNote({ ok: false, text: `That didn't work: ${(e as Error).message}` });
    }
    setBackup(await api.backupStatus());
  };

  const save = async (thenTest: boolean) => {
    setBusy(true);
    setStatus(null);
    try {
      const s = await api.setSettings({ apiKey, model, baseUrl, embeddingModel, dictationModel });
      onSaved(s);
      setApiKey("");
      if (thenTest) {
        const reply = await api.testConnection();
        setStatus({ ok: true, text: `Connected. The model replied: “${reply}”` });
      } else {
        setView("main");
        setStatus(null);
      }
    } catch (e) {
      const msg = (e as Error).message;
      setStatus({ ok: false, text: msg.includes("NOT_CONFIGURED") ? "Add both an API key and a model name first." : friendly(msg) });
    } finally {
      setBusy(false);
    }
  };

  if (view === "calendar" && cal) {
    return (
      <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
        <div className="dialog wide" role="dialog" aria-label="Settings">
          <ConnectGoogle status={cal} onStatus={calChanged} onClose={() => setView("main")} />
          <div className="row end">
            <div className="spacer" />
            <button className="ghost" onClick={onClose}>Close</button>
          </div>
        </div>
      </div>
    );
  }

  if (view === "api") {
    return (
      <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
        <div className="dialog" role="dialog" aria-label="Settings">
          <h2>API settings</h2>
          <p className="hint">Petunia runs on your AI model with your own API key. The key is stored encrypted on this computer and is only sent to the service address below.</p>
          <div className="form">
            <label>API key
              <input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder={settings.hasApiKey ? "Saved. Leave blank to keep it." : "Paste your key"} />
            </label>
            <label>Model name
              <input value={model} onChange={(e) => setModel(e.target.value)} placeholder="The exact model ID from your provider's dashboard" />
            </label>
            <label>Service address
              <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
            </label>
            <label>Embedding model (for meaning-based search; leave blank to search by keywords only)
              <input value={embeddingModel} onChange={(e) => setEmbeddingModel(e.target.value)} />
            </label>
            <label>Dictation model (turns your voice into text; leave blank to turn the microphone button off)
              <input value={dictationModel} onChange={(e) => setDictationModel(e.target.value)} />
            </label>
          </div>
          {status && <div className={status.ok ? "note ok" : "error"} role="status">{status.text}</div>}
          <div className="row">
            <button className="primary" disabled={busy} onClick={() => save(false)}>Save</button>
            <button className="ghost" disabled={busy} onClick={() => save(true)}>{busy ? "Working…" : "Save and test connection"}</button>
          </div>
          <div className="row end">
            <button className="ghost" onClick={() => { setView("main"); setStatus(null); }}>Back to settings</button>
            <div className="spacer" />
            <button className="ghost" onClick={onClose}>Close</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog" role="dialog" aria-label="Settings">
        <h2>Settings</h2>

        <section aria-label="Petunia">
          <h3>Petunia</h3>
          <div className="setting-line">
            <div>
              <div>{settings.hasApiKey ? `Connected with ${settings.model}` : "Not set up yet"}</div>
              <div className="hint">The API key, model and service address.</div>
            </div>
            <button className="ghost outlined" onClick={() => setView("api")}>Open API settings</button>
          </div>
        </section>

        <section aria-label="Google Calendar">
          <h3>Google Calendar</h3>
          <div className="setting-line">
            <div>
              <div>{!cal ? "…" : cal.connected ? (cal.mode === "service" ? `Connected to ${cal.calendarId}` : "Connected") : "Not connected"}</div>
              <div className="hint">{cal?.connected ? "Your events show on the Calendar tab and Petunia can schedule for you." : "Tasks and reminders work without it."}</div>
            </div>
            {cal?.connected
              ? (confirmDisconnect
                ? <div className="row"><button className="ghost outlined" onClick={async () => { setConfirmDisconnect(false); calChanged(await api.calDisconnect()); }}>Yes, disconnect</button><button className="ghost" onClick={() => setConfirmDisconnect(false)}>Keep</button></div>
                : <button className="ghost outlined" onClick={() => setConfirmDisconnect(true)}>Disconnect</button>)
              : <button className="ghost outlined" onClick={() => setView("calendar")}>Connect Google Calendar</button>}
          </div>
        </section>

        <section aria-label="Updates">
          <h3>Updates</h3>
          <div className="setting-line">
            <div>
              <div>Life Hub {settings.version}</div>
              <div className="hint">New versions are downloaded from GitHub. Your memories and settings are kept.</div>
            </div>
            <button className="ghost outlined" disabled={!!updateBusy} onClick={checkUpdate}>{updateBusy === "check" ? "Checking…" : "Check for updates"}</button>
          </div>
          {update?.available && (
            <div className="update-offer">
              <span>Version {update.latest} is available.</span>
              <button className="primary" disabled={!!updateBusy} onClick={installUpdate}>{updateBusy === "install" ? `Downloading… ${progress}%` : "Download and install"}</button>
            </div>
          )}
          {updateNote && <div className={updateNote.ok ? "note ok" : "error"} role="status">{updateNote.text}</div>}
        </section>

        <section aria-label="Overlay">
          <h3>Reader</h3>
          <p className="hint">The reader is where news stories open inside Life Hub.</p>
          <div className="form">
            <label className="check">
              <input type="checkbox" checked={readerAdblock} onChange={(e) => { setReaderAdblock(e.target.checked); void api.setSettings({ readerAdblock: e.target.checked }).then(onSaved); }} />
              Block ads and trackers
            </label>
            <label className="check">
              <input type="checkbox" checked={readerDark} onChange={(e) => { setReaderDark(e.target.checked); void api.setSettings({ readerDark: e.target.checked }).then(onSaved); }} />
              Dark mode (turns light pages dark; pictures and video keep their colours)
            </label>
          </div>

          <h3>Reminders and goals</h3>
          <p className="hint">Reminders ring at their time with a pop-up in Life Hub and a Windows notification. Goal nudges are gentler: at most one per goal per day, from the hour you pick, and never in quiet hours.</p>
          <div className="form">
            <label className="check">
              <input type="checkbox" checked={pingSound} onChange={(e) => { setPingSound(e.target.checked); void api.setSettings({ pingSound: e.target.checked }).then(onSaved); }} />
              Play a sound with reminders
            </label>
            <div className="row wrap">
              <label>Goal nudges from
                <select aria-label="Goal nudges from" value={settings.goalHour} onChange={(e) => void api.setSettings({ goalHour: Number(e.target.value) }).then(onSaved)}>
                  {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{new Date(2020, 0, 1, h).toLocaleTimeString(undefined, { hour: "numeric" })}</option>)}
                </select>
              </label>
              <label>Quiet from
                <input type="time" aria-label="Quiet hours start" value={settings.quietFrom} onChange={(e) => e.target.value && void api.setSettings({ quietFrom: e.target.value }).then(onSaved)} />
              </label>
              <label>until
                <input type="time" aria-label="Quiet hours end" value={settings.quietTo} onChange={(e) => e.target.value && void api.setSettings({ quietTo: e.target.value }).then(onSaved)} />
              </label>
            </div>
          </div>

          <h3>Overlay</h3>
          <p className="hint">These shortcuts work from anywhere in Windows, even while another program is in front. Closing the window keeps Life Hub running next to the clock; right-click its icon there to quit.</p>
          <div className="form">
            <label className="check">
              <input type="checkbox" checked={startWithWindows} onChange={(e) => { setStartWithWindows(e.target.checked); void saveOverlay({ startWithWindows: e.target.checked }); }} />
              Open Life Hub when Windows starts
            </label>
            {startWithWindows && settings.startStatus === "on" && <p className="hint" role="status">Windows confirms Life Hub is on its start-up list.{settings.lastLoginStart ? ` It last started Life Hub at sign-in on ${new Date(settings.lastLoginStart).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}.` : " It has not started Life Hub at sign-in yet since this was set up; it should the next time you sign in to Windows."}</p>}
            {startWithWindows && settings.startStatus === "blocked" && <div className="error" role="alert">Windows has this switched off. Open Task Manager (Ctrl+Shift+Esc), go to "Startup apps", find Life Hub and set it to Enabled.</div>}
            {startWithWindows && settings.startStatus === "failed" && <div className="error" role="alert">Windows did not accept the start-up entry. Untick this box and tick it again; if this message stays, tell Claude.</div>}
            <label className="check">
              <input type="checkbox" checked={stripIcons} onChange={(e) => { setStripIcons(e.target.checked); void saveOverlay({ stripIcons: e.target.checked }); }} />
              Show open programs as icons only (one icon per program; click it to pick a window)
            </label>
            <label className="check">
              <input type="checkbox" checked={classicFullscreen} onChange={(e) => { setClassicFullscreen(e.target.checked); void saveOverlay({ classicFullscreen: e.target.checked }); }} />
              Use classic full screen (turn this on if the Windows taskbar shows over Life Hub; it can flicker when Life Hub takes focus)
            </label>
            <label className="check">
              <input type="checkbox" checked={backdrop} onChange={async (e) => { setBackdropNote(null); setBackdrop(e.target.checked); onSaved(await api.backdropSet(e.target.checked)); }} />
              Backdrop mode: hide the Windows taskbar on the main screen, so Life Hub takes its place
            </label>
            <p className="hint">Clicking a program in the strip switches to it and leaves Life Hub behind; clicking anywhere else on Life Hub, or the "Life Hub" button at the end of the strip, brings it to the front. Turning this on starts a 20-second trial that switches itself off unless you press Keep. Ctrl+Alt+Shift+B turns it off from anywhere. The taskbar returns while Life Hub is minimized or closed.</p>
            {settings.backdropProblem && <div className="error" role="alert">{settings.backdropProblem}</div>}
            <div className="row wrap">
              <button className="ghost outlined" onClick={async () => { const s = await api.backdropRestore(); onSaved(s); setBackdropNote("Done. The Windows taskbar has been told to show itself."); }} title="Use this if the Windows taskbar on your main screen has gone missing">Bring back the Windows taskbar</button>
              {backdropNote && <span className="note" role="status">{backdropNote}</span>}
            </div>
            <label>Show or hide Life Hub
              <input value={toggleHotkey} onChange={(e) => setToggleHotkey(e.target.value)} placeholder="Off" />
            </label>
            <label>Quick capture (a small box to tell Petunia something without leaving what you're doing)
              <input value={captureHotkey} onChange={(e) => setCaptureHotkey(e.target.value)} placeholder="Off" />
            </label>
          </div>
          <p className="hint">Write shortcuts like Ctrl+Alt+Space or Ctrl+Shift+L. Leave a box empty to turn that shortcut off.</p>
          {overlayNote && <div className={overlayNote.ok ? "note ok" : "error"} role="status">{overlayNote.text}</div>}
          <div className="row">
            <button className="ghost outlined" onClick={() => saveOverlay({ toggleHotkey, captureHotkey })}>Save shortcuts</button>
          </div>
        </section>

        <section aria-label="Backup">
          <h3>Backup</h3>
          <p className="hint">
            Life Hub copies its whole database here once a day and keeps the last 30 days. Choose a folder inside OneDrive or Google Drive to keep copies off this computer.
          </p>
          {backup && (
            <div className="backup-info">
              <div className="path">{backup.folder}</div>
              <div className="date">{backup.latest ? `${backup.count} ${backup.count === 1 ? "backup" : "backups"} · latest ${backup.latest}` : "No backups yet"}</div>
            </div>
          )}
          {backupNote && <div className={backupNote.ok ? "note ok" : "error"} role="status">{backupNote.text}</div>}
          <div className="row wrap">
            <button className="ghost outlined" onClick={() => backupAct(async () => { await api.backupNow(); return "Backed up."; })}>Back up now</button>
            <button className="ghost outlined" onClick={() => backupAct(async () => { const r = await api.backupExport(); return `Exported ${r.count} ${r.count === 1 ? "memory" : "memories"} as text files to “${r.folder}”.`; })}>Export as text files</button>
            <button className="ghost outlined" onClick={() => backupAct(async () => { await api.backupChoose(); })}>Change folder</button>
            <button className="ghost outlined" onClick={() => backupAct(async () => { await api.backupOpen(); })}>Open folder</button>
          </div>
        </section>

        <div className="row end">
          <div className="spacer" />
          <button className="ghost" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}
