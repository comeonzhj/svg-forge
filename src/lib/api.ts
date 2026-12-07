import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export type BackendKind = "auto" | "local" | "endpoint" | "space";

export interface Settings {
  backend: BackendKind;
  language: "zh" | "en";
  mirror: "modelscope" | "hf-mirror";
  device: "auto" | "cuda" | "mps" | "cpu";
  resolution: "auto" | "1024" | "2048";
  endpointBase: string;
  endpointModel: string;
  endpointKey: string;
  spaceUrl: string;
  hfToken: string;
  maxTokens: number;
  temperature: number;
  autoContinue: boolean;
  setupComplete: boolean;
  torchVariant: "cpu" | "cuda";
}

export interface EngineStatus {
  venvReady: boolean;
  modelReady: boolean;
  alive: boolean;
  device: string | null;
  dataDir: string;
  modelBytes: number;
  backend: "local" | "endpoint" | "space";
}

export interface ConvertRequest {
  id: number;
  imageB64: string;
  mime: string;
  maxTokens: number;
  temperature: number;
  autoContinue: boolean;
}

export const api = {
  getSettings: () => invoke<Settings>("get_settings"),
  saveSettings: (settings: Settings) => invoke<void>("save_settings", { settings }),
  engineStatus: () => invoke<EngineStatus>("engine_status"),
  startSetup: (mirror: string, torchVariant: string, skipModel: boolean) =>
    invoke<void>("start_setup", { mirror, torchVariant, skipModel }),
  cancelSetup: () => invoke<void>("cancel_setup"),
  stopEngine: () => invoke<void>("stop_engine"),
  convert: (request: ConvertRequest) => invoke<void>("convert", { request }),
  cancelConvert: () => invoke<void>("cancel_convert"),
  readClipboardImage: () => invoke<string | null>("read_clipboard_image"),
  readImageFile: (path: string) =>
    invoke<{ name: string; width: number; height: number; dataUrl: string }>("read_image_file", { path }),
  saveSvg: (path: string, content: string) => invoke<string>("save_svg", { path, content }),
  revealPath: (path: string) => invoke<void>("reveal_path", { path }),
  openModelDir: () => invoke<void>("open_model_dir"),
};

export interface ConvertStartEvent { id: number; backend: "local" | "endpoint" | "space" }
export interface ConvertDeltaEvent { id: number; text: string; tokens?: number }
export interface ConvertRoundEvent { id: number; round: number; message: string }
export interface ConvertDoneEvent {
  id: number;
  svg: string | null;
  raw: string;
  tokens: number;
  rounds: number;
  ms: number;
  incomplete: boolean;
}
export interface ConvertErrorEvent { id: number; message: string; cancelled?: boolean }
export interface SetupProgressEvent {
  stage: string;
  percent?: number;
  label?: string;
  log?: string;
  file?: string;
  filePercent?: number;
  bytes?: number;
  total?: number;
}

export const events = {
  onConvertStart: (cb: (e: ConvertStartEvent) => void): Promise<UnlistenFn> =>
    listen<ConvertStartEvent>("convert:start", (e) => cb(e.payload)),
  onConvertDelta: (cb: (e: ConvertDeltaEvent) => void): Promise<UnlistenFn> =>
    listen<ConvertDeltaEvent>("convert:delta", (e) => cb(e.payload)),
  onConvertRound: (cb: (e: ConvertRoundEvent) => void): Promise<UnlistenFn> =>
    listen<ConvertRoundEvent>("convert:round", (e) => cb(e.payload)),
  onConvertDone: (cb: (e: ConvertDoneEvent) => void): Promise<UnlistenFn> =>
    listen<ConvertDoneEvent>("convert:done", (e) => cb(e.payload)),
  onConvertError: (cb: (e: ConvertErrorEvent) => void): Promise<UnlistenFn> =>
    listen<ConvertErrorEvent>("convert:error", (e) => cb(e.payload)),
  onSetupProgress: (cb: (e: SetupProgressEvent) => void): Promise<UnlistenFn> =>
    listen<SetupProgressEvent>("setup:progress", (e) => cb(e.payload)),
  onSetupFinished: (cb: (e: { ok: boolean; cancelled?: boolean; message?: string }) => void): Promise<UnlistenFn> =>
    listen<{ ok: boolean; cancelled?: boolean; message?: string }>("setup:finished", (e) => cb(e.payload)),
  onEngineStatus: (cb: (e: { state: string; message?: string; device?: string; dtype?: string }) => void): Promise<UnlistenFn> =>
    listen<{ state: string; message?: string; device?: string; dtype?: string }>("engine:status", (e) => cb(e.payload)),
  onEngineLog: (cb: (e: { line: string }) => void): Promise<UnlistenFn> =>
    listen<{ line: string }>("engine:log", (e) => cb(e.payload)),
};

/** Model input contract: long edge fitted into a 2048² gray canvas, alpha on white. */
export async function prepareForModel(dataUrl: string, size = 2048): Promise<string> {
  const image = await loadImage(dataUrl);
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas is unavailable");
  ctx.fillStyle = "rgb(127,127,127)";
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = "rgb(127,127,127)";
  ctx.fillRect(0, 0, size, size);
  const scale = Math.min(size / image.naturalWidth, size / image.naturalHeight);
  const w = Math.round(image.naturalWidth * scale);
  const h = Math.round(image.naturalHeight * scale);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(image, Math.round((size - w) / 2), Math.round((size - h) / 2), w, h);
  return canvas.toDataURL("image/png");
}

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Could not read the image"));
    image.src = src;
  });
}

export function b64Of(dataUrl: string): string {
  const index = dataUrl.indexOf(";base64,");
  return index >= 0 ? dataUrl.slice(index + 8) : dataUrl;
}

export function mimeOf(dataUrl: string): string {
  const match = /^data:([^;]+);/.exec(dataUrl);
  return match ? match[1] : "image/png";
}

/** Best-effort live preview of an in-flight, not-yet-closed SVG document. */
export function partialSvg(raw: string): string | null {
  const start = raw.indexOf("<svg");
  if (start < 0) return null;
  let body = raw.slice(start);
  const end = body.lastIndexOf(">");
  if (end < 0) return null;
  body = body.slice(0, end + 1);
  if (body.includes("</svg>")) return body.slice(0, body.indexOf("</svg>") + 6);
  // drop a trailing half-written tag so the browser can still parse the rest
  body = body.replace(/<[^<>]*$/, "");
  return body + "</svg>";
}
