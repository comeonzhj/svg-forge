import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  api,
  events,
  type EngineStatus,
  type Settings,
} from "../lib/api";
import { IconChip, IconCloud, IconClose, IconServer, IconSparkle } from "./Icons";

interface Props {
  settings: Settings;
  engine: EngineStatus | null;
  onClose: () => void;
  onSaved: (settings: Settings) => void;
}

const BACKENDS: Array<{
  id: Settings["backend"];
  title: string;
  hint: string;
  icon: ReactNode;
}> = [
  {
    id: "auto",
    title: "Automatic",
    hint: "Local model when installed, otherwise the hosted Space",
    icon: <IconSparkle />,
  },
  {
    id: "local",
    title: "Local model",
    hint: "Unlimited-SVG runs on this machine (GPU recommended)",
    icon: <IconChip />,
  },
  {
    id: "space",
    title: "Cloud",
    hint: "Hugging Face ZeroGPU Space, no download",
    icon: <IconCloud />,
  },
  {
    id: "endpoint",
    title: "Endpoint",
    hint: "Your own vLLM / OpenAI-compatible server",
    icon: <IconServer />,
  },
];

function formatBytes(bytes: number): string {
  if (!bytes) return "0 MB";
  const gb = bytes / 1024 ** 3;
  if (gb >= 1) return gb.toFixed(2) + " GB";
  return (bytes / 1024 ** 2).toFixed(0) + " MB";
}

export function SettingsModal({ settings, engine, onClose, onSaved }: Props) {
  const [draft, setDraft] = useState<Settings>(settings);
  const [tab, setTab] = useState<"model" | "advanced">("model");
  const [status, setStatus] = useState<EngineStatus | null>(engine);
  const [setupRunning, setSetupRunning] = useState(false);
  const [percent, setPercent] = useState(0);
  const [stageLabel, setStageLabel] = useState("");
  const [log, setLog] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const logRef = useRef<HTMLDivElement | null>(null);

  const isWindows = typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent);

  useEffect(() => {
    api.engineStatus().then(setStatus).catch(() => undefined);
  }, []);

  useEffect(() => {
    const cleanups: Array<() => void> = [];
    let disposed = false;
    const track = (p: Promise<() => void>) =>
      p.then((fn) => {
        if (disposed) fn();
        else cleanups.push(fn);
      });

    track(
      events.onSetupProgress((event) => {
        setSetupRunning(true);
        if (typeof event.percent === "number") setPercent(Math.min(100, event.percent));
        if (event.label) setStageLabel(event.label);
        if (event.log) {
          setLog((prev) => {
            const next = [...prev, event.log as string];
            return next.slice(-200);
          });
        }
      }),
    );
    track(
      events.onSetupFinished((event) => {
        setSetupRunning(false);
        if (event.ok) {
          setStageLabel("Ready");
          setPercent(100);
          api.engineStatus().then(setStatus).catch(() => undefined);
        } else if (event.cancelled) {
          setStageLabel("Setup cancelled");
        } else {
          setError(event.message ?? "Setup failed");
          setStageLabel("Setup failed");
        }
      }),
    );
    return () => {
      disposed = true;
      cleanups.forEach((fn) => fn());
    };
  }, []);

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [log]);

  const update = <K extends keyof Settings>(key: K, value: Settings[K]) => {
    const next = { ...draft, [key]: value };
    setDraft(next);
    void api.saveSettings(next).then(() => onSaved(next));
  };

  const startSetup = async () => {
    setError(null);
    setLog([]);
    setPercent(0);
    setSetupRunning(true);
    setStageLabel("Starting…");
    try {
      await api.startSetup(draft.mirror, isWindows ? draft.torchVariant : "cpu", false);
    } catch (err) {
      setSetupRunning(false);
      setError(String(err));
    }
  };

  const localReady = status?.venvReady && status?.modelReady;

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal">
        <header className="modal-head">
          <div>
            <h3>Settings</h3>
            <p>Choose how SVG Forge runs Unlimited-SVG</p>
          </div>
          <button className="icon-button" onClick={onClose} aria-label="Close">
            <IconClose />
          </button>
        </header>

        <div className="tabs">
          <button className={tab === "model" ? "active" : ""} onClick={() => setTab("model")}>
            Model
          </button>
          <button className={tab === "advanced" ? "active" : ""} onClick={() => setTab("advanced")}>
            Advanced
          </button>
        </div>

        <div className="modal-body">
          {tab === "model" ? (
            <>
              <div className="backend-grid">
                {BACKENDS.map((backend) => (
                  <button
                    key={backend.id}
                    className={"backend-card" + (draft.backend === backend.id ? " active" : "")}
                    onClick={() => update("backend", backend.id)}
                  >
                    <span className="backend-icon">{backend.icon}</span>
                    <span className="backend-title">{backend.title}</span>
                    <span className="backend-hint">{backend.hint}</span>
                  </button>
                ))}
              </div>

              <div className="section">
                <div className="section-head">
                  <h4>Local engine</h4>
                  <span className={"badge" + (localReady ? " ok" : "")}>
                    {localReady ? "Installed" : "Not installed"}
                  </span>
                </div>
                <p className="section-hint">
                  Downloads Python, PyTorch and the 6.7 GB Unlimited-SVG weights into{" "}
                  <code>{status?.dataDir ?? "app data"}</code>. Local inference is fast on an NVIDIA
                  GPU; on Apple silicon it is CPU-only and much slower (the automatic backend
                  therefore prefers the cloud there).
                </p>

                <div className="field-row">
                  <label>
                    Download source
                    <select
                      value={draft.mirror}
                      onChange={(e) => update("mirror", e.target.value as Settings["mirror"])}
                      disabled={setupRunning}
                    >
                      <option value="modelscope">ModelScope (魔搭)</option>
                      <option value="hf-mirror">Hugging Face mirror (hf-mirror.com)</option>
                    </select>
                  </label>
                  {isWindows && (
                    <label>
                      PyTorch build
                      <select
                        value={draft.torchVariant}
                        onChange={(e) => update("torchVariant", e.target.value as Settings["torchVariant"])}
                        disabled={setupRunning}
                      >
                        <option value="cuda">CUDA 12.6 (NVIDIA GPU)</option>
                        <option value="cpu">CPU only</option>
                      </select>
                    </label>
                  )}
                </div>

                {setupRunning && (
                  <div className="progress-block">
                    <div className="progress-head">
                      <span>{stageLabel || "Working…"}</span>
                      <span>{Math.round(percent)}%</span>
                    </div>
                    <div className="progress">
                      <div className="progress-fill" style={{ width: Math.max(2, percent) + "%" }} />
                    </div>
                    <div className="setup-log" ref={logRef}>
                      {log.length === 0 ? <span className="setup-log-empty">Starting…</span> : null}
                      {log.map((line, index) => (
                        <div key={index}>{line}</div>
                      ))}
                    </div>
                  </div>
                )}

                {error && <div className="alert">{error}</div>}

                <div className="section-actions">
                  {setupRunning ? (
                    <button className="ghost" onClick={() => void api.cancelSetup()}>
                      Cancel download
                    </button>
                  ) : (
                    <button className="primary" onClick={() => void startSetup()}>
                      {localReady ? "Reinstall / repair engine" : "Download model & set up"}
                    </button>
                  )}
                  <button className="ghost" onClick={() => void api.openModelDir()}>
                    Show model folder
                  </button>
                  {status && status.modelBytes > 0 && (
                    <span className="muted">On disk: {formatBytes(status.modelBytes)}</span>
                  )}
                </div>
              </div>
            </>
          ) : (
            <>
              <div className="section">
                <h4>Generation</h4>
                <div className="field-row">
                  <label>
                    Max new tokens
                    <input
                      type="number"
                      min={512}
                      max={30000}
                      step={256}
                      value={draft.maxTokens}
                      onChange={(e) => update("maxTokens", Number(e.target.value))}
                    />
                  </label>
                  <label>
                    Temperature
                    <input
                      type="number"
                      min={0}
                      max={1.5}
                      step={0.05}
                      value={draft.temperature}
                      onChange={(e) => update("temperature", Number(e.target.value))}
                    />
                  </label>
                </div>
                <label className="switch">
                  <input
                    type="checkbox"
                    checked={draft.autoContinue}
                    onChange={(e) => update("autoContinue", e.target.checked)}
                  />
                  <span>Continue automatically when a drawing hits the token limit</span>
                </label>
                <p className="section-hint">
                  0 temperature keeps CAD, charts and diagrams faithful; 0.5–0.8 is livelier for
                  photos and illustrations.
                </p>
              </div>

              <div className="section">
                <h4>Local engine</h4>
                <div className="field-row">
                  <label>
                    Device
                    <select
                      value={draft.device}
                      onChange={(e) => update("device", e.target.value as Settings["device"])}
                    >
                      <option value="auto">Auto</option>
                      <option value="cuda">NVIDIA CUDA</option>
                      <option value="mps">Apple Metal (MPS) — experimental</option>
                      <option value="cpu">CPU</option>
                    </select>
                  </label>
                  <label>
                    Input resolution
                    <select
                      value={draft.resolution}
                      onChange={(e) => update("resolution", e.target.value as Settings["resolution"])}
                    >
                      <option value="auto">Auto (2048 on CUDA, 1024 otherwise)</option>
                      <option value="2048">2048 (max detail, needs 30 GB+)</option>
                      <option value="1024">1024 (lighter, Metal/CPU friendly)</option>
                    </select>
                  </label>
                </div>
                <p className="section-hint">
                  Changing the device or resolution restarts the local engine on the next run.
                </p>
              </div>

              <div className="section">
                <h4>OpenAI-compatible endpoint</h4>
                <div className="field-col">
                  <label>
                    Base URL
                    <input
                      value={draft.endpointBase}
                      placeholder="http://127.0.0.1:10000/v1"
                      onChange={(e) => update("endpointBase", e.target.value)}
                    />
                  </label>
                  <div className="field-row">
                    <label>
                      Model
                      <input
                        value={draft.endpointModel}
                        onChange={(e) => update("endpointModel", e.target.value)}
                      />
                    </label>
                    <label>
                      API key
                      <input
                        type="password"
                        value={draft.endpointKey}
                        placeholder="optional"
                        onChange={(e) => update("endpointKey", e.target.value)}
                      />
                    </label>
                  </div>
                </div>
                <p className="section-hint">
                  Point this at a vLLM server started with the command from the model card. The app
                  speaks the OpenAI chat-completions streaming API.
                </p>
              </div>

              <div className="section">
                <h4>Hugging Face Space</h4>
                <div className="field-col">
                  <label>
                    Space URL
                    <input value={draft.spaceUrl} onChange={(e) => update("spaceUrl", e.target.value)} />
                  </label>
                  <label>
                    HF token (optional, raises ZeroGPU quota)
                    <input
                      type="password"
                      value={draft.hfToken ?? ""}
                      placeholder="hf_…"
                      onChange={(e) => update("hfToken", e.target.value)}
                    />
                  </label>
                </div>
              </div>
            </>
          )}
        </div>

        <footer className="modal-foot">
          <span className="muted">Changes save automatically</span>
          <button className="primary" onClick={onClose}>
            Done
          </button>
        </footer>
      </div>
    </div>
  );
}
