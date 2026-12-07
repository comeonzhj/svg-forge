#!/usr/bin/env python3
"""Unlimited-SVG local inference engine for SVG Forge.

Keeps the model warm and speaks newline-delimited JSON over stdin/stdout.

  in : {"id":1,"image_b64":"<png/jpeg base64>","max_tokens":8192,
        "temperature":0.0,"partial_svg":""}
  out: {"type":"start"|"delta"|"done"|"error", ...}

All library chatter is pushed to stderr so stdout stays a clean protocol.
"""
from __future__ import annotations

import argparse
import base64
import io
import json
import math
import os
import sys
import tempfile
import threading
import time
import traceback
from contextlib import nullcontext

# Metal has no antialiased bicubic upsample (used by the DeepEncoder position
# embedding interpolation); let those few ops fall back to the CPU instead of
# aborting the whole generation.
if sys.platform == "darwin":
    os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")

PROMPT = "<image> SVG:"
INPUT_RESOLUTION = 2048
IMAGE_TOKEN_ID = 128815
PATCH_SIZE = 16
DOWNSAMPLE_RATIO = 4
CONTEXT = 32768
MAX_NEW_TOKENS = 30000


def log(*args):
    print(*args, file=sys.stderr, flush=True)


# The vendored modelling code calls .cuda() inside forward(), which breaks on
# Metal/CPU. These are one-line, behaviour-preserving rewrites applied to the
# downloaded snapshot before transformers copies it into its module cache.
SOURCE_PATCHES = [
    (
        "images_seq_mask[idx].unsqueeze(-1).cuda()",
        "images_seq_mask[idx].unsqueeze(-1).to(images_in_this_batch.device)",
    ),
]


def patch_model_sources(model_dir: str) -> None:
    from pathlib import Path

    path = Path(model_dir) / "modeling_unlimitedsvg.py"
    if not path.exists():
        return
    source = path.read_text(encoding="utf-8")
    patched = source
    for old, new in SOURCE_PATCHES:
        patched = patched.replace(old, new)
    if patched != source:
        path.write_text(patched, encoding="utf-8")
        log("[patch] applied device-agnostic fixes to modeling_unlimitedsvg.py")


def emit(payload):
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def pick_device(requested: str):
    import torch

    if requested == "cuda" or (requested == "auto" and torch.cuda.is_available()):
        return "cuda"
    if requested == "mps":
        return "mps"
    if requested == "auto" and sys.platform == "darwin":
        # Auto never picks Metal: torch 2.6's MPS kernels produce degenerate
        # tokens for this model (the CPU path is correct but slow). Metal stays
        # available as an explicit opt-in.
        return "cpu"
    if requested == "cpu":
        return "cpu"
    if requested == "auto":
        return "cpu"
    return requested


def pick_dtype(device: str, requested: str = "auto"):
    import torch

    if requested == "fp32":
        return torch.float32
    if requested == "fp16":
        return torch.float16
    if requested == "bf16":
        return torch.bfloat16
    if device == "cpu":
        return torch.float32
    if device == "mps":
        # Metal's bfloat16 support is uneven in torch 2.6 (vision attention
        # produced degenerate tokens); float16 is the safe fast path.
        return torch.float16
    return torch.bfloat16


class Engine:
    def __init__(self, model_dir: str, device: str, resolution: str = "auto", dtype: str = "auto"):
        import torch

        self.torch = torch
        self.model_dir = model_dir
        self.device = pick_device(device)
        if resolution == "auto" or not resolution:
            # 2048² is the reference resolution, but its 4096² attention maps do
            # not fit in unified memory on Apple silicon; Metal/CPU use 1024².
            self.resolution = 2048 if self.device == "cuda" else 1024
        else:
            self.resolution = int(resolution)
        self.dtype = pick_dtype(self.device, dtype)
        self.model = None
        self.tokenizer = None
        self.load_error = None
        self._lock = threading.Lock()

    # ---------------------------------------------------------------- loading
    def load(self):
        import torch
        from transformers import AutoModel, AutoTokenizer

        started = time.time()
        patch_model_sources(self.model_dir)
        emit({"type": "status", "stage": "tokenizer", "message": "Loading tokenizer"})
        self.tokenizer = AutoTokenizer.from_pretrained(self.model_dir, trust_remote_code=True)

        emit({"type": "status", "stage": "weights", "message": "Loading weights"})
        model = self._load_weights(AutoModel)

        emit({"type": "status", "stage": "to-device",
              "message": f"Moving model to {self.device}"})
        model = model.eval()
        if self.device != "cpu":
            model = model.to(self.device)
        self.model = model

        module = sys.modules[type(model).__module__]
        self.format_messages = module.format_messages
        self.text_encode = module.text_encode
        self.load_pil_images = module.load_pil_images
        self.BasicImageTransform = module.BasicImageTransform

        emit({"type": "ready", "device": self.device, "resolution": self.resolution,
              "dtype": str(self.dtype).replace("torch.", ""),
              "load_ms": int((time.time() - started) * 1000),
              "torch": torch.__version__})

    def _load_weights(self, AutoModel):
        import torch

        kwargs = dict(
            trust_remote_code=True,
            use_safetensors=True,
            torch_dtype=self.dtype,
            attn_implementation="eager",
            low_cpu_mem_usage=True,
        )
        try:
            return AutoModel.from_pretrained(self.model_dir, **kwargs)
        except Exception as exc:  # noqa: BLE001 - vendored loader is picky
            log(f"[load] low_cpu_mem_usage failed ({exc!r}); falling back to state_dict")
            from pathlib import Path

            from safetensors import safe_open
            from safetensors.torch import load_file

            weights = sorted(p for p in Path(self.model_dir).glob("model*.safetensors"))
            metadata = None
            if len(weights) == 1:
                with safe_open(weights[0], framework="pt", device="cpu") as shard:
                    metadata = shard.metadata()
            state = load_file(str(weights[0]), device="cpu") if metadata is None else None
            options = {"low_cpu_mem_usage": False}
            if state is not None:
                options["state_dict"] = state
            try:
                return AutoModel.from_pretrained(self.model_dir, **{**kwargs, **options})
            finally:
                state = None

    # ------------------------------------------------------------ generation
    def _build_inputs(self, image_path: str, partial_svg: str):
        import torch
        from PIL import ImageOps

        conversation = [
            {"role": "<|User|>", "content": PROMPT, "images": [image_path]},
            {"role": "<|Assistant|>", "content": partial_svg},
        ]
        prompt = self.format_messages(conversations=conversation, sft_format="plain", system_prompt="")
        images = self.load_pil_images(conversation)
        transform = self.BasicImageTransform(mean=(0.5, 0.5, 0.5), std=(0.5, 0.5, 0.5), normalize=True)
        num_queries = math.ceil((self.resolution // PATCH_SIZE) / DOWNSAMPLE_RATIO)
        text_splits = prompt.split("<image>")

        tokenized_str: list[int] = []
        seq_mask: list[bool] = []
        image_tensors = []
        spatial: list[list[int]] = []
        for text_sep, image in zip(text_splits, images):
            sep_tokens = self.text_encode(self.tokenizer, text_sep, bos=False, eos=False)
            tokenized_str += sep_tokens
            seq_mask += [False] * len(sep_tokens)
            global_view = ImageOps.pad(
                image, (self.resolution, self.resolution),
                color=tuple(int(x * 255) for x in transform.mean),
            )
            image_tensors.append(transform(global_view).to(self.dtype))
            spatial.append([1, 1])
            image_tokens = ([IMAGE_TOKEN_ID] * num_queries + [IMAGE_TOKEN_ID]) * num_queries
            image_tokens += [IMAGE_TOKEN_ID]
            tokenized_str += image_tokens
            seq_mask += [True] * len(image_tokens)
        sep_tokens = self.text_encode(self.tokenizer, text_splits[-1], bos=False, eos=False)
        while len(sep_tokens) > 1 and sep_tokens[-1] == self.tokenizer.eos_token_id:
            sep_tokens.pop()
        tokenized_str += sep_tokens
        seq_mask += [False] * len(sep_tokens)

        tokenized_str = [0] + tokenized_str
        seq_mask = [False] + seq_mask
        return (
            torch.LongTensor(tokenized_str),
            torch.tensor(seq_mask, dtype=torch.bool),
            torch.stack(image_tensors, dim=0),
            torch.tensor(spatial, dtype=torch.long),
            len(tokenized_str),
        )

    def generate(self, req: dict, stream_out):
        import torch
        from transformers import TextIteratorStreamer

        rid = req.get("id")
        partial_svg = req.get("partial_svg") or ""
        temperature = float(req.get("temperature") or 0.0)
        max_tokens = int(req.get("max_tokens") or 8192)
        raw = base64.b64decode(req["image_b64"])
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "input.png")
            with open(path, "wb") as fh:
                fh.write(raw)
            input_ids, images_seq_mask, images_ori, spatial, prompt_tokens = self._build_inputs(path, partial_svg)

        limit = max(1, min(max_tokens, MAX_NEW_TOKENS, CONTEXT - prompt_tokens))
        dev = self.device
        input_ids = input_ids.unsqueeze(0).to(dev)
        images_ori = images_ori.to(dev)
        images_seq_mask = images_seq_mask.unsqueeze(0).to(dev)
        images_crop = torch.zeros((1, 3, self.resolution, self.resolution), dtype=self.dtype, device=dev)

        streamer = TextIteratorStreamer(self.tokenizer, skip_prompt=True, skip_special_tokens=False, timeout=7200.0)
        kwargs = dict(
            input_ids=input_ids,
            images=[(images_crop, images_ori)],
            images_seq_mask=images_seq_mask,
            images_spatial_crop=spatial,
            eos_token_id=self.tokenizer.eos_token_id,
            streamer=streamer,
            max_new_tokens=limit,
            use_cache=True,
        )
        if temperature > 0:
            kwargs.update(do_sample=True, temperature=temperature, top_p=1.0, top_k=0, repetition_penalty=1.0)
        else:
            kwargs.update(do_sample=False, no_repeat_ngram_size=0, repetition_penalty=1.0)

        if dev == "cuda":
            autocast = torch.autocast("cuda", dtype=torch.bfloat16)
        elif dev == "mps":
            autocast = torch.autocast("mps", dtype=self.dtype)
        else:
            autocast = nullcontext()

        errors: list[BaseException] = []

        def worker():
            try:
                with autocast, torch.no_grad():
                    self.model.generate(**kwargs)
            except BaseException as exc:  # noqa: BLE001 - surfaced to the client
                traceback.print_exc()
                errors.append(exc)

        thread = threading.Thread(target=worker, daemon=True)
        thread.start()

        eos_text = self.tokenizer.decode([self.tokenizer.eos_token_id], skip_special_tokens=False)
        produced = 0
        started = time.perf_counter()
        stream_out({"type": "start", "id": rid, "prompt_tokens": prompt_tokens, "limit": limit})
        try:
            for chunk in streamer:
                chunk = chunk.replace(eos_text, "")
                if chunk:
                    produced += 1
                    stream_out({"type": "delta", "id": rid, "text": chunk, "tokens": produced})
        finally:
            thread.join(timeout=120.0)
        elapsed = max(time.perf_counter() - started, 1e-6)
        if errors:
            raise errors[0]
        stream_out({"type": "done", "id": rid, "tokens": produced,
                    "ms": int(elapsed * 1000), "tok_per_s": round(produced / elapsed, 2)})


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--model-dir", required=True)
    parser.add_argument("--device", default="auto")
    parser.add_argument("--resolution", default="auto")
    parser.add_argument("--dtype", default="auto", help="auto|fp32|fp16|bf16")
    parser.add_argument("--probe", action="store_true", help="load, report, exit")
    args = parser.parse_args()

    sys.stdout.reconfigure(line_buffering=True)
    engine = Engine(args.model_dir, args.device, args.resolution, args.dtype)
    try:
        engine.load()
    except Exception as exc:  # noqa: BLE001
        traceback.print_exc()
        emit({"type": "error", "fatal": True, "message": f"{type(exc).__name__}: {exc}"})
        return 1
    if args.probe:
        emit({"type": "bye"})
        return 0

    lock = threading.Lock()
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except json.JSONDecodeError:
            log(f"[proto] bad json: {line[:200]}")
            continue
        if req.get("type") == "shutdown":
            break
        try:
            with lock:
                engine.generate(req, emit)
        except Exception as exc:  # noqa: BLE001
            traceback.print_exc()
            emit({"type": "error", "id": req.get("id"), "message": f"{type(exc).__name__}: {exc}"})
    return 0


if __name__ == "__main__":
    sys.exit(main())
