import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  api,
  b64Of,
  events,
  mimeOf,
  partialSvg,
  prepareForModel,
  type EngineStatus,
  type Settings,
} from "./lib/api";
import { SettingsModal } from "./components/SettingsModal";
import {
  IconChip,
  IconClipboard,
  IconCloud,
  IconCode,
  IconCopy,
  IconDownload,
  IconFolder,
  IconGear,
  IconImage,
  IconServer,
  IconSparkle,
  IconVector,
} from "./components/Icons";

type Status = "idle" | "preparing" | "converting" | "done" | "error";

interface Source {
  name: string;
  dataUrl: string;
  width: number;
  height: number;
}

export default function App() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [engine, setEngine] = useState<EngineStatus | null>(null);
  const [source, setSource] = useState<Source | null>(null);
  const [raw, setRaw] = useState("");
  const [svg, setSvg] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>("idle");
  const [error, setError] = useState<string | null>(null);
  const [tokens, setTokens] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [tab, setTab] = useState<"preview" | "code">("preview");
  const [showSettings, setShowSettings] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [engineMsg, setEngineMsg] = useState("");
  const [dragging, setDragging] = useState(false);

  const rawRef = useRef("");
  const requestId = useRef(0);
  const startedAt = useRef(0);
  const toastTimer = useRef<number | null>(null);

  const flash = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2600);
  }, []);

  const refreshStatus = useCallback(async () => {
    try {
      setEngine(await api.engineStatus());
    } catch {
      /* status is optional */
    }
  }, []);

  useEffect(() => {
    api.getSettings().then(setSettings).catch(() => setSettings(null));
    refreshStatus();
  }, [refreshStatus]);

  useEffect(() => {
    if (typeof navigator !== "undefined" && /Mac/i.test(navigator.platform)) {
      document.body.classList.add("is-mac");
    }
  }, []);

  useEffect(() => {
    const unlisteners: Array<() => void> = [];
    let disposed = false;
    const track = (p: Promise<() => void>) =>
      p.then((fn) => {
        if (disposed) fn();
        else unlisteners.push(fn);
      });

    track(events.onConvertStart(() => {
      setStatus("converting");
      setTokens(0);
      setElapsed(0);
    }));
    track(events.onConvertDelta((event) => {
      if (event.id !== requestId.current) return;
      rawRef.current += event.text;
      if (typeof event.tokens === "number") setTokens(event.tokens);
      else setTokens((t) => t + 1);
    }));
    track(events.onConvertRound((event) => {
      if (event.id !== requestId.current) return;
      setEngineMsg(String(event.message));
    }));
    track(events.onConvertDone((event) => {
      if (event.id !== requestId.current) return;
      rawRef.current = event.raw;
      setRaw(event.raw);
      setSvg(event.svg);
      setStatus(event.svg ? "done" : "error");
      setElapsed(event.ms);
      setEngineMsg("");
      if (!event.svg) {
        setError("The model did not finish a complete <svg> document. Try again or raise the token limit.");
      }
      refreshStatus();
    }));
    track(events.onConvertError((event) => {
      if (event.id !== requestId.current) return;
      setStatus(event.cancelled ? "idle" : "error");
      setError(event.cancelled ? null : event.message);
      setEngineMsg("");
      if (!event.cancelled) flash(event.message);
    }));
    track(events.onEngineStatus((event) => {
      if (event.message) setEngineMsg(event.state === "ready" ? "" : String(event.message));
      if (event.state === "ready" || event.state === "error") refreshStatus();
    }));
    track(events.onSetupProgress(() => refreshStatus()));
    track(events.onSetupFinished(() => {
      refreshStatus();
      api.getSettings().then(setSettings).catch(() => undefined);
    }));

    return () => {
      disposed = true;
      unlisteners.forEach((fn) => fn());
    };
  }, [flash, refreshStatus]);

  useEffect(() => {
    if (status !== "converting") return;
    const timer = window.setInterval(() => setRaw(rawRef.current), 140);
    const tick = window.setInterval(() => {
      if (startedAt.current) setElapsed(Date.now() - startedAt.current);
    }, 500);
    return () => {
      window.clearInterval(timer);
      window.clearInterval(tick);
    };
  }, [status]);

  const convert = useCallback(
    async (current: Source | null = source, config: Settings | null = settings) => {
      if (!current || !config) return;
      setError(null);
      setSvg(null);
      setRaw("");
      rawRef.current = "";
      setStatus("preparing");
      setEngineMsg("");
      try {
        const prepared = await prepareForModel(current.dataUrl);
        const id = Date.now();
        requestId.current = id;
        startedAt.current = Date.now();
        setStatus("converting");
        await api.convert({
          id,
          imageB64: b64Of(prepared),
          mime: mimeOf(prepared),
          maxTokens: config.maxTokens,
          temperature: config.temperature,
          autoContinue: config.autoContinue,
        });
      } catch (err) {
        setStatus("error");
        setError(String(err));
      }
    },
    [settings, source],
  );

  const applyImage = useCallback(
    async (dataUrl: string, name: string) => {
      const img = new Image();
      img.src = dataUrl;
      await img.decode().catch(() => undefined);
      const next: Source = {
        name,
        dataUrl,
        width: img.naturalWidth || 0,
        height: img.naturalHeight || 0,
      };
      setSource(next);
      setTab("preview");
      await convert(next);
    },
    [convert],
  );

  const pasteImage = useCallback(async () => {
    try {
      const dataUrl = await api.readClipboardImage();
      if (!dataUrl) {
        flash("No image on the clipboard");
        return;
      }
      await applyImage(dataUrl, "Clipboard");
    } catch (err) {
      flash(String(err));
    }
  }, [applyImage, flash]);

  const openFile = useCallback(async () => {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const picked = await open({
      multiple: false,
      directory: false,
      filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp", "tif", "tiff", "bmp", "gif"] }],
    });
    if (!picked || Array.isArray(picked)) return;
    const file = await api.readImageFile(picked);
    await applyImage(file.dataUrl, file.name);
  }, [applyImage]);

  const saveSvgFile = useCallback(async () => {
    if (!svg) return;
    const { save } = await import("@tauri-apps/plugin-dialog");
    const base = (source?.name ?? "drawing").replace(/\.[^.]+$/, "");
    const path = await save({
      defaultPath: base + ".svg",
      filters: [{ name: "SVG", extensions: ["svg"] }],
    });
    if (!path) return;
    try {
      await api.saveSvg(path, svg);
      flash("SVG saved");
    } catch (err) {
      flash(String(err));
    }
  }, [flash, source, svg]);

  const copySvgCode = useCallback(async () => {
    if (!svg) return;
    const { writeText } = await import("@tauri-apps/plugin-clipboard-manager");
    await writeText(svg);
    flash("SVG code copied");
  }, [flash, svg]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const meta = event.metaKey || event.ctrlKey;
      if (!meta) return;
      if (event.key.toLowerCase() === "v" && !event.shiftKey) {
        event.preventDefault();
        void pasteImage();
      } else if (event.key.toLowerCase() === "s") {
        event.preventDefault();
        void saveSvgFile();
      } else if (event.key === "Enter") {
        event.preventDefault();
        void convert();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    import("@tauri-apps/api/webview")
      .then(({ getCurrentWebview }) =>
        getCurrentWebview().onDragDropEvent((event) => {
          if (event.payload.type === "over") setDragging(true);
          else if (event.payload.type === "leave") setDragging(false);
          else if (event.payload.type === "drop") {
            setDragging(false);
            const path = event.payload.paths.find((p) => /\.(png|jpe?g|webp|tiff?|bmp|gif)$/i.test(p));
            if (!path) return;
            api
              .readImageFile(path)
              .then((file) => applyImage(file.dataUrl, file.name))
              .catch((err) => flash(String(err)));
          }
        }),
      )
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [applyImage, flash]);

  const svgPreview = useMemo(() => (svg ? svg : partialSvg(raw)), [raw, svg]);
  const busy = status === "converting" || status === "preparing";

  const backendLabel = useMemo(() => {
    const kind = engine?.backend ?? "space";
    if (kind === "local") return engine?.device ? "Local · " + engine.device.toUpperCase() : "Local model";
    if (kind === "endpoint") return "Remote endpoint";
    return "Cloud · HF Space";
  }, [engine]);

  const backendIcon =
    engine?.backend === "local" ? <IconChip /> : engine?.backend === "endpoint" ? <IconServer /> : <IconCloud />;

  return (
    <div className="app">
      <header className="titlebar" data-tauri-drag-region>
        <div className="brand" data-tauri-drag-region>
          <span className="brand-mark">
            <IconVector width={20} height={20} />
          </span>
          <div className="brand-text" data-tauri-drag-region>
            <strong>SVG Forge</strong>
            <span>image to editable vector</span>
          </div>
        </div>
        <div className="titlebar-actions">
          <button className="pill" onClick={() => setShowSettings(true)} title="Model settings">
            {backendIcon}
            <span>{backendLabel}</span>
          </button>
          <button className="icon-button" onClick={() => setShowSettings(true)} title="Settings">
            <IconGear />
          </button>
        </div>
      </header>

      <main className={"workspace" + (dragging ? " dragging" : "")}>
        <section className="pane pane-source">
          <div className="pane-head">
            <h2>
              <IconImage width={16} height={16} /> Source image
            </h2>
            <div className="pane-head-actions">
              <button className="ghost" onClick={() => void pasteImage()}>
                <IconClipboard width={15} height={15} /> Paste
              </button>
              <button className="ghost" onClick={() => void openFile()}>
                <IconFolder width={15} height={15} /> Open
              </button>
            </div>
          </div>

          <div
            className={"stage" + (source ? " has-image" : "")}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              const file = e.dataTransfer.files?.[0];
              if (!file) return;
              const reader = new FileReader();
              reader.onload = () => void applyImage(String(reader.result), file.name);
              reader.readAsDataURL(file);
            }}
          >
            {source ? (
              <img className="source-image" src={source.dataUrl} alt={source.name} />
            ) : (
              <div className="dropzone">
                <div className="dropzone-icon">
                  <IconVector width={26} height={26} />
                </div>
                <p className="dropzone-title">Drop an image here</p>
                <p className="dropzone-sub">or press Cmd+V to paste from the clipboard</p>
                <button className="primary" onClick={() => void openFile()}>
                  Choose image
                </button>
              </div>
            )}
            {busy && (
              <div className="stage-overlay">
                <div className="spinner" />
                <span>{status === "preparing" ? "Preparing image…" : engineMsg || "Tracing vectors…"}</span>
              </div>
            )}
          </div>

          <div className="pane-foot">
            <div className="meta">
              {source ? (
                <>
                  <span className="meta-name" title={source.name}>
                    {source.name}
                  </span>
                  <span className="meta-dim">
                    {source.width} × {source.height}
                  </span>
                </>
              ) : (
                <span className="meta-dim">No image loaded</span>
              )}
            </div>
            <div className="foot-actions">
              {source && (
                <button
                  className="ghost"
                  onClick={() => {
                    setSource(null);
                    setSvg(null);
                    setRaw("");
                    setStatus("idle");
                    setError(null);
                  }}
                >
                  Clear
                </button>
              )}
              <button className="primary" disabled={!source || busy} onClick={() => void convert()}>
                <IconSparkle width={16} height={16} />
                {busy ? "Converting…" : svg ? "Convert again" : "Convert to SVG"}
              </button>
            </div>
          </div>
        </section>

        <section className="pane pane-output">
          <div className="pane-head">
            <h2>
              <IconVector width={16} height={16} /> Vector output
            </h2>
            <div className="pane-head-actions">
              <div className="segmented">
                <button className={tab === "preview" ? "active" : ""} onClick={() => setTab("preview")}>
                  Preview
                </button>
                <button className={tab === "code" ? "active" : ""} onClick={() => setTab("code")}>
                  <IconCode width={14} height={14} /> Code
                </button>
              </div>
              <button className="ghost" disabled={!svg} onClick={() => void copySvgCode()}>
                <IconCopy width={15} height={15} /> Copy
              </button>
              <button className="ghost" disabled={!svg} onClick={() => void saveSvgFile()}>
                <IconDownload width={15} height={15} /> Save
              </button>
            </div>
          </div>

          {error && (
            <div className="error-banner" role="alert">
              <span>{error}</span>
              <button className="icon-button" onClick={() => setError(null)} aria-label="Dismiss">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M18 6 6 18M6 6l12 12" strokeLinecap="round" />
                </svg>
              </button>
            </div>
          )}

          <div className={"output " + tab}>
            {tab === "preview" ? (
              svgPreview ? (
                <div className="canvas">
                  <div
                    className={"svg-host" + (status === "converting" ? " streaming" : "")}
                    dangerouslySetInnerHTML={{ __html: svgPreview }}
                  />
                </div>
              ) : (
                <div className="placeholder">
                  <IconVector width={36} height={36} />
                  <p>Your vector appears here</p>
                  <span>Drop or paste an image to start tracing</span>
                </div>
              )
            ) : (
              <pre className="code">{svg ?? raw ?? ""}</pre>
            )}
          </div>

          <div className="statusbar">
            <span className="status-item">
              {busy ? <span className="dot live" /> : svg ? <span className="dot ok" /> : <span className="dot" />}
              {busy ? "Generating" : svg ? "Ready" : status === "error" ? "Failed" : "Idle"}
            </span>
            {tokens > 0 && <span className="status-item">{tokens.toLocaleString()} tokens</span>}
            {elapsed > 0 && <span className="status-item">{(elapsed / 1000).toFixed(1)}s</span>}
            {svg && <span className="status-item">{(new Blob([svg]).size / 1024).toFixed(1)} KB</span>}
            <span className="status-item backend">
              {backendIcon}
              {backendLabel}
            </span>
            {error && (
              <span className="status-item error" title={error}>
                {error}
              </span>
            )}
          </div>
        </section>
      </main>

      {toast && <div className="toast">{toast}</div>}

      {showSettings && settings && (
        <SettingsModal
          settings={settings}
          engine={engine}
          onClose={() => setShowSettings(false)}
          onSaved={(next) => {
            setSettings(next);
            refreshStatus();
          }}
        />
      )}
    </div>
  );
}
