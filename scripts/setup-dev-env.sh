set -euo pipefail
APP="$HOME/Library/Application Support/com.comeonzhj.svgforge"
mkdir -p "$APP/runtime"
export UV_PYTHON_INSTALL_DIR="$APP/runtime/python"
export UV_CACHE_DIR="$APP/runtime/uv-cache"
export UV_LINK_MODE=copy
cd /Users/jia/Downloads/codes/img-svg/src-tauri/engine
uv venv --python 3.12 "$APP/runtime/venv"
uv pip install --python "$APP/runtime/venv/bin/python" "torch==2.6.0" "torchvision==0.21.0"
uv pip install --python "$APP/runtime/venv/bin/python" -r requirements.txt
"$APP/runtime/venv/bin/python" -c "import torch, transformers; print('torch', torch.__version__, 'mps', torch.backends.mps.is_available(), 'tf', transformers.__version__)"
