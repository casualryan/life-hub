import { useState } from "react";
import { api, type Settings } from "./api.ts";
import { friendly } from "./util.ts";

export function SettingsDialog({ settings, onClose, onSaved }: { settings: Settings; onClose: () => void; onSaved: (s: Settings) => void }) {
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState(settings.model);
  const [baseUrl, setBaseUrl] = useState(settings.baseUrl);
  const [embeddingModel, setEmbeddingModel] = useState(settings.embeddingModel);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async (thenTest: boolean) => {
    setBusy(true);
    setStatus(null);
    try {
      const s = await api.setSettings({ apiKey, model, baseUrl, embeddingModel });
      onSaved(s);
      setApiKey("");
      if (thenTest) {
        const reply = await api.testConnection();
        setStatus({ ok: true, text: `Connected. The model replied: “${reply}”` });
      } else {
        onClose();
      }
    } catch (e) {
      const msg = (e as Error).message;
      setStatus({ ok: false, text: msg.includes("NOT_CONFIGURED") ? "Add both an API key and a model name first." : friendly(msg) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog" role="dialog" aria-label="Settings">
        <h2>Settings</h2>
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
        </div>
        {status && <div className={status.ok ? "note ok" : "error"} role="status">{status.text}</div>}
        <div className="row">
          <button className="primary" disabled={busy} onClick={() => save(false)}>Save</button>
          <button className="ghost" disabled={busy} onClick={() => save(true)}>{busy ? "Working…" : "Save and test connection"}</button>
          <div className="spacer" />
          <button className="ghost" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}
