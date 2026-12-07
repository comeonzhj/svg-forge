import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, events, type EngineStatus, type Settings } from "../lib/api";
import type { MessageKey } from "../lib/i18n";
import { IconChip, IconCloud, IconClose, IconServer, IconSpark } from "./Icons";

interface Props {
  settings: Settings;
  engine: EngineStatus | null;
  t: (key: MessageKey) => string;
  onClose: () => void;
  onSaved: (settings: Settings) => void;
}

interface BackendOption {
  id: Settings["backend"];
  titleKey: MessageKey;
  hintKey: MessageKey;
  icon: ReactNode;
}

const BACKENDS: BackendOption[] = [
  { id: "auto", titleKey: "auto", hintKey: "autoHint", icon: <IconSpark /> },
  { id: "local", titleKey: "local", hintKey: "localHint", icon: <IconChip /> },
  { id: "space", titleKey: "cloud", hintKey: "cloudHint", icon: <IconCloud /> },
  { id: "endpoint", titleKey: "endpoint", hintKey: "endpointHint", icon: <IconServer /> },
];

function formatBytes(bytes: number): string {
  if (!bytes) return "0 MB";
  const gb = bytes / 1024 ** 3;
  if (gb >= 1) return gb.toFixed(2) + " GB";
  return (bytes / 1024 ** 2).toFixed(0) + " MB";
}

export function SettingsModal({ settings, engine, t, onClose, onSaved }: Props) {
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
          setLog((prev) => [...prev, event.log as string].slice(-200));
        }
      }),
    );
    track(
      events.onSetupFinished((event) => {
        setSetupRunning(false);
        if (event.ok) {
          setStageLabel(t("setupDone"));
          setPercent(100);
          api.engineStatus().then(setStatus).catch(() => undefined);
        } else if (event.cancelled) {
          setStageLabel(t("cancelled"));
        } else {
          setError(event.message ?? t("setupFailed"));
          setStageLabel(t("setupFailed"));
        }
      }),
    );
    return () => {
      disposed = true;
      cleanups.forEach((fn) => fn());
    };
  }, [t]);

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
    setStageLabel(t("starting"));
    try {
      await api.startSetup(draft.mirror, isWindows ? draft.torchVariant : "cpu", false);
    } catch (err) {
      setSetupRunning(false);
      setError(String(err));
    }
  };

  const localReady = Boolean(status?.venvReady && status?.modelReady);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal">
        <header className="modal-head">
          <div>
            <h3>{t("settings")}</h3>
            <p>{t("settingsSub")}</p>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <IconClose />
          </button>
        </header>

        <div className="tabs">
          <button className={tab === "model" ? "active" : ""} onClick={() => setTab("model")}>
            {t("model")}
          </button>
          <button className={tab === "advanced" ? "active" : ""} onClick={() => setTab("advanced")}>
            {t("advanced")}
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
                    <span className="backend-title">{t(backend.titleKey)}</span>
                    <span className="backend-hint">{t(backend.hintKey)}</span>
                  </button>
                ))}
              </div>

              <div className="section">
                <div className="section-head">
                  <h4>{t("localEngine")}</h4>
                  <span className={"badge" + (localReady ? " ok" : "")}>
                    {localReady ? t("installed") : t("notInstalled")}
                  </span>
                </div>
                <p className="section-hint">
                  {t("localNote")} <code>{status?.dataDir ?? "app data"}</code>. {t("localNote2")}
                </p>

                <div className="field-row">
                  <label>
                    {t("downloadSource")}
                    <select
                      value={draft.mirror}
                      onChange={(e) => update("mirror", e.target.value as Settings["mirror"])}
                      disabled={setupRunning}
                    >
                      <option value="modelscope">{t("mirrorModelscope")}</option>
                      <option value="hf-mirror">{t("mirrorHf")}</option>
                    </select>
                  </label>
                  {isWindows && (
                    <label>
                      {t("torchBuild")}
                      <select
                        value={draft.torchVariant}
                        onChange={(e) => update("torchVariant", e.target.value as Settings["torchVariant"])}
                        disabled={setupRunning}
                      >
                        <option value="cuda">CUDA 12.6</option>
                        <option value="cpu">CPU</option>
                      </select>
                    </label>
                  )}
                </div>

                {setupRunning && (
                  <div className="progress-block">
                    <div className="progress-head">
                      <span>{stageLabel || t("working")}</span>
                      <span>{Math.round(percent)}%</span>
                    </div>
                    <div className="progress">
                      <div className="progress-fill" style={{ width: Math.max(2, percent) + "%" }} />
                    </div>
                    <div className="setup-log" ref={logRef}>
                      {log.length === 0 ? <span className="setup-log-empty">{t("starting")}</span> : null}
                      {log.map((line, index) => (
                        <div key={index}>{line}</div>
                      ))}
                    </div>
                  </div>
                )}

                {error && <div className="alert">{error}</div>}

                <div className="section-actions">
                  {setupRunning ? (
                    <button className="ghost-pill" onClick={() => void api.cancelSetup()}>
                      {t("cancelDownload")}
                    </button>
                  ) : (
                    <button className="cta" onClick={() => void startSetup()}>
                      {localReady ? t("reinstall") : t("downloadSetup")}
                    </button>
                  )}
                  <button className="ghost-pill" onClick={() => void api.openModelDir()}>
                    {t("showFolder")}
                  </button>
                  {status && status.modelBytes > 0 && (
                    <span className="muted">
                      {t("onDisk")}: {formatBytes(status.modelBytes)}
                    </span>
                  )}
                </div>
              </div>
            </>
          ) : (
            <>
              <div className="section">
                <h4>{t("generation")}</h4>
                <div className="field-row">
                  <label>
                    {t("maxTokens")}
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
                    {t("temperature")}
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
                  <span>{t("autoContinue")}</span>
                </label>
                <p className="section-hint">{t("temperatureHint")}</p>
              </div>

              <div className="section">
                <h4>{t("localRuntime")}</h4>
                <div className="field-row">
                  <label>
                    {t("device")}
                    <select
                      value={draft.device}
                      onChange={(e) => update("device", e.target.value as Settings["device"])}
                    >
                      <option value="auto">{t("deviceAuto")}</option>
                      <option value="cuda">{t("deviceCuda")}</option>
                      <option value="mps">{t("deviceMps")}</option>
                      <option value="cpu">{t("deviceCpu")}</option>
                    </select>
                  </label>
                  <label>
                    {t("inputResolution")}
                    <select
                      value={draft.resolution}
                      onChange={(e) => update("resolution", e.target.value as Settings["resolution"])}
                    >
                      <option value="auto">{t("resAuto")}</option>
                      <option value="2048">{t("res2048")}</option>
                      <option value="1024">{t("res1024")}</option>
                    </select>
                  </label>
                </div>
                <p className="section-hint">{t("runtimeHint")}</p>
              </div>

              <div className="section">
                <h4>{t("endpointTitle")}</h4>
                <div className="field-col">
                  <label>
                    {t("baseUrl")}
                    <input
                      value={draft.endpointBase}
                      placeholder="http://127.0.0.1:10000/v1"
                      onChange={(e) => update("endpointBase", e.target.value)}
                    />
                  </label>
                  <div className="field-row">
                    <label>
                      {t("modelName")}
                      <input
                        value={draft.endpointModel}
                        onChange={(e) => update("endpointModel", e.target.value)}
                      />
                    </label>
                    <label>
                      {t("apiKey")}
                      <input
                        type="password"
                        value={draft.endpointKey}
                        placeholder="optional"
                        onChange={(e) => update("endpointKey", e.target.value)}
                      />
                    </label>
                  </div>
                </div>
                <p className="section-hint">{t("endpointSectionHint")}</p>
              </div>

              <div className="section">
                <h4>{t("hfSpace")}</h4>
                <div className="field-col">
                  <label>
                    {t("spaceUrl")}
                    <input value={draft.spaceUrl} onChange={(e) => update("spaceUrl", e.target.value)} />
                  </label>
                  <label>
                    {t("hfToken")}
                    <input
                      type="password"
                      value={draft.hfToken ?? ""}
                      placeholder="hf_..."
                      onChange={(e) => update("hfToken", e.target.value)}
                    />
                  </label>
                </div>
              </div>
            </>
          )}
        </div>

        <footer className="modal-foot">
          <span className="muted">{t("autoSave")}</span>
          <button className="ghost-pill" onClick={onClose}>
            {t("done")}
          </button>
        </footer>
      </div>
    </div>
  );
}
