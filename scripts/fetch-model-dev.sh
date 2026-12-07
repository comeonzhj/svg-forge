#!/bin/bash
set -euo pipefail
DEST="$HOME/Library/Application Support/com.comeonzhj.svgforge/models/Unlimited-SVG"
mkdir -p "$DEST"
FILES="config.json configuration.json configuration_deepseek_v2.py conversation.py deepencoder.py modeling_deepseekv2.py modeling_unlimitedsvg.py processor_config.json special_tokens_map.json tokenizer.json tokenizer_config.json model.safetensors.index.json LICENSE"
for f in $FILES; do
  if [ -f "$DEST/$f" ]; then echo "skip $f"; continue; fi
  echo "get $f"
  curl -fsSL "https://www.modelscope.cn/api/v1/models/baidu/Unlimited-SVG/repo?Revision=master&FilePath=$f" -o "$DEST/$f"
done
if [ ! -f "$DEST/model-00001-of-000001.safetensors" ]; then
  echo "get weights"
  curl -fL --retry 5 --retry-delay 3 -o "$DEST/model-00001-of-000001.safetensors.part" "https://www.modelscope.cn/api/v1/models/baidu/Unlimited-SVG/repo?Revision=master&FilePath=model-00001-of-000001.safetensors"
  mv "$DEST/model-00001-of-000001.safetensors.part" "$DEST/model-00001-of-000001.safetensors"
fi
ls -la "$DEST"
