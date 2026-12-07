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
import { makeT, type Lang } from "./lib/i18n";
import { SettingsModal } from "./components/SettingsModal";
import {
  IconClipboard,
  IconCode,
  IconCopy,
  IconDownload,
  IconFolder,
  IconGear,
  IconImage,
  IconSpark,
  IconVector,
  LogoGlyph,
  SparkOutline,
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

  const lang: Lang = settings?.language === "en" ? "en" : "zh";
  const t = useMemo(() => makeT(lang), [lang]);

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
      else setTokens((value) => value + 1);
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
      if (!event.svg) setError(makeT(settings?.language === "en" ? "en" : "zh")("incomplete"));
      refreshStatus();
    }));
    track(events.onConvertError((event) => {
      // localized hint for the most common cloud failure
      if (event.id !== requestId.current) return;
      setStatus(event.cancelled ? "idle" : "error");
      const message = event.message;
      const friendly = /ZeroGPUQuotaExceeded/i.test(message ?? "") ? t("quotaError") : message;
      setError(event.cancelled ? null : friendly);
      setEngineMsg("");
      if (!event.cancelled) flash(friendly ?? "");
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
  }, [flash, refreshStatus, settings?.language, t]);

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
        flash(t("noClipboard"));
        return;
      }
      await applyImage(dataUrl, "Clipboard");
    } catch (err) {
      flash(String(err));
    }
  }, [applyImage, flash, t]);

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
      flash(t("savedDone"));
    } catch (err) {
      flash(String(err));
    }
  }, [flash, source, svg, t]);

  const copySvgCode = useCallback(async () => {
    if (!svg) return;
    const { writeText } = await import("@tauri-apps/plugin-clipboard-manager");
    await writeText(svg);
    flash(t("copyDone"));
  }, [flash, svg, t]);

  const setLanguage = useCallback(
    async (next: Lang) => {
      if (!settings) return;
      const updated = { ...settings, language: next };
      setSettings(updated);
      await api.saveSettings(updated).catch(() => undefined);
    },
    [settings],
  );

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
      } else if (event.key === ",") {
        event.preventDefault();
        setShowSettings(true);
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
    if (kind === "local") {
      return engine?.device ? t("localBackend") + " · " + engine.device.toUpperCase() : t("localBackend");
    }
    if (kind === "endpoint") return t("endpointBackend");
    return t("cloudBackend");
  }, [engine, t]);

  return (
    <div className="app">
      <header className="topbar" data-tauri-drag-region>
        <div className="brand" data-tauri-drag-region>
          <LogoGlyph size={22} className="brand-glyph" />
          <span className="brand-name">SVG Forge</span>
          <span className="brand-sub">{t("tagline")}</span>
        </div>
        <div className="topbar-right">
          <div className="lang-switch">
            <button className={lang === "zh" ? "active" : ""} onClick={() => void setLanguage("zh")}>
              中文
            </button>
            <button className={lang === "en" ? "active" : ""} onClick={() => void setLanguage("en")}>
              EN
            </button>
          </div>
          <button className="status-pill" onClick={() => setShowSettings(true)} title={t("settings")}>
            <span className="status-dot" />
            {backendLabel}
          </button>
          <button className="icon-btn" onClick={() => setShowSettings(true)} title={t("settings")}>
            <IconGear />
          </button>
        </div>
      </header>

      <main className={"workbench" + (dragging ? " dragging" : "")}>
        <section className="card source-card">
          <div className="card-head">
            <h2 className="card-title">
              <IconImage width={15} height={15} /> {t("source")}
            </h2>
            <div className="head-actions">
              <button className="ghost-pill" onClick={() => void pasteImage()}>
                <IconClipboard width={14} height={14} /> {t("paste")}
              </button>
              <button className="ghost-pill" onClick={() => void openFile()}>
                <IconFolder width={14} height={14} /> {t("open")}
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
                <SparkOutline size={44} className="dropzone-art" style={{ color: "#d6d3d1" }} />
                <p className="dropzone-title">{t("dropTitle")}</p>
                <p className="dropzone-sub">{t("dropSub")}</p>
                <button className="ghost-pill" onClick={() => void openFile()}>
                  {t("chooseImage")}
                </button>
              </div>
            )}
            {busy && (
              <div className="stage-overlay">
                <div className="spinner" />
                <span>{status === "preparing" ? t("preparing") : engineMsg || t("tracing")}</span>
              </div>
            )}
          </div>

          <div className="card-foot">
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
                <span className="meta-dim">{t("noImage")}</span>
              )}
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              {source && (
                <button
                  className="ghost-pill"
                  onClick={() => {
                    setSource(null);
                    setSvg(null);
                    setRaw("");
                    setStatus("idle");
                    setError(null);
                  }}
                >
                  {t("clear")}
                </button>
              )}
              <button className="cta" disabled={!source || busy} onClick={() => void convert()}>
                <IconSpark width={15} height={15} />
                {busy ? t("converting") : svg ? t("convertAgain") : t("convert")}
              </button>
            </div>
          </div>
        </section>

        <section className="card output-card">
          <div className="card-head">
            <h2 className="card-title">
              <IconVector width={15} height={15} /> {t("output")}
            </h2>
            <div className="head-actions">
              <div className="pill-group">
                <button className={tab === "preview" ? "active" : ""} onClick={() => setTab("preview")}>
                  {t("preview")}
                </button>
                <button className={tab === "code" ? "active" : ""} onClick={() => setTab("code")}>
                  <IconCode width={13} height={13} /> {t("code")}
                </button>
              </div>
              <button className="ghost-pill" disabled={!svg} onClick={() => void copySvgCode()}>
                <IconCopy width={14} height={14} /> {t("copy")}
              </button>
              <button className="ghost-pill" disabled={!svg} onClick={() => void saveSvgFile()}>
                <IconDownload width={14} height={14} /> {t("save")}
              </button>
            </div>
          </div>

          {error && (
            <div className="error-banner" role="alert">
              <span>{error}</span>
              <button className="icon-btn" onClick={() => setError(null)} aria-label="Dismiss">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                  <path d="M18 6 6 18M6 6l12 12" strokeLinecap="round" />
                </svg>
              </button>
            </div>
          )}

          <div className="preview">
            {tab === "preview" ? (
              svgPreview ? (
                <div className="preview-inner">
                  <div
                    className="svg-host"
                    dangerouslySetInnerHTML={{ __html: svgPreview }}
                  />
                </div>
              ) : (
                <div className="placeholder">
                  <SparkOutline size={54} className="placeholder-art" style={{ color: "#0c0a09" }} />
                  <h1>
                    {t("emptyTitleA")} <em>{t("emptyHighlight")}</em>
                  </h1>
                  <p>{t("emptySub")}</p>
                </div>
              )
            ) : (
              <pre className="code">{svg ?? raw ?? ""}</pre>
            )}
          </div>

          <div className="statusbar">
            <span className="status-item">
              {busy ? <span className="dot live" /> : svg ? <span className="dot ok" /> : <span className="dot" />}
              {busy ? t("generating") : svg ? t("ready") : status === "error" ? t("failed") : t("idle")}
            </span>
            {tokens > 0 && <span className="status-item">{tokens.toLocaleString()} tokens</span>}
            {elapsed > 0 && <span className="status-item">{(elapsed / 1000).toFixed(1)}s</span>}
            {svg && <span className="status-item">{(new Blob([svg]).size / 1024).toFixed(1)} KB</span>}
            <span className="status-item backend">
              <span className="status-dot" />
              {backendLabel}
            </span>
          </div>
        </section>
      </main>

      {toast && <div className="toast">{toast}</div>}

      {showSettings && settings && (
        <SettingsModal
          settings={settings}
          engine={engine}
          t={t}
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
