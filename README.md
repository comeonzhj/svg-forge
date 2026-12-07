# SVG Forge

把任意图片（照片、截图、手绘稿、图表、CAD 图）变成**可编辑的矢量 SVG**。
图形界面基于 [Tauri 2](https://tauri.app) 构建，内核是百度开源的
[Unlimited-SVG](https://github.com/baidu/Unlimited-SVG)（3.3B MoE，约 0.5B 激活参数）。

> Turn any bitmap into a structured, editable SVG with Baidu's Unlimited-SVG model.
> Native macOS + Windows desktop app, ~12 MB shell (no Electron), local or remote inference.

---

## 功能

- **拖拽 / 粘贴**：拖入图片，或按 `Cmd/Ctrl + V` 直接粘贴剪贴板里的截图。
- **流式生图**：模型边生成边渲染，SVG 在你眼前逐步"画"出来。
- **保存 SVG / 复制代码**：一键存盘（`Cmd/Ctrl + S`）或把 SVG 源码复制到剪贴板。
- **长图续画**：单次 token 用尽后自动续写（模型支持 partial-SVG continuation），
  复杂大图不会画到一半被截断。
- **中英双语界面**：默认中文，右上角一键切换 English。
- **三种后端**，随时切换：
  | 后端 | 说明 |
  | --- | --- |
  | 本地模型 | 在自己的机器上跑 Unlimited-SVG，完全离线；安装时从 ModelScope 或 hf-mirror 下载 6.7 GB 权重 |
  | 云端 Space | 直接调用 Hugging Face 上的 ZeroGPU Space，零下载、开箱即用 |
  | 自定义 Endpoint | 接入你自己的 vLLM / 任意 OpenAI 兼容服务 |

## 界面

![SVG Forge](docs/screenshot.png)

## 下载安装

前往 [Releases](../../releases)：

- **macOS**（Apple silicon）：`.dmg`，Developer ID 签名 + Apple 公证（notarized），双击即可运行。
- **Windows 10/11 x64**：`.exe`（NSIS 安装包）或 `.msi`。

> Windows 版本未做代码签名，首次运行 SmartScreen 可能提示"未知发布者"，选择"更多信息 → 仍要运行"即可。

### 安装后第一步

macOS / Windows 的本地引擎都需要一次性初始化（约 7–9 GB 下载）。首次打开应用后：

1. 右上角点齿轮 → **Model**；
2. 选 **Local model**；
3. 选下载源（ModelScope / hf-mirror）后点 **Download model & set up**。

下载期间可以先用 **Cloud** 后端（默认）出图。

## 让模型跑起来

### 方式一：本地模型（推荐有 NVIDIA GPU 的机器）

打开 **Settings → Model → Local model**，选择下载源：

- **ModelScope（魔搭）**：国内直连，默认选项。
- **Hugging Face mirror（hf-mirror.com）**：HF 国内镜像。

点"Download model & set up"，客户端会自动完成：

1. 用内置的 [uv](https://github.com/astral-sh/uv) 准备独立的 Python 3.12 运行环境（不影响系统 Python）；
2. 安装 PyTorch（Windows 可选 CUDA 12.6 或纯 CPU）；
3. 从所选镜像下载 6.7 GB 权重到应用数据目录，支持断点续传；
4. 加载模型并常驻内存，之后的转换无需等待加载。

模型运行设备自动选择：**CUDA → Apple Metal (MPS) → CPU**。

> **Apple 芯片说明**：本地推理在 Apple silicon 上走 CPU（正确但慢，约 0.3 tok/s），Metal(MPS)
> 目前仍是实验性选项（torch 2.6 的 MPS 内核在这个模型上会输出退化结果）。因此在 macOS 上
> "自动"后端会优先使用云端；想要速度请用 NVIDIA 机器或自己的 vLLM 服务。

### 方式二：云端（零配置）

默认后端是"自动"：本地模型没装好时自动走 Hugging Face Space
[`akhaliq/Unlimited-SVG-ZeroGPU`](https://huggingface.co/spaces/akhaliq/Unlimited-SVG-ZeroGPU)。
免费额度受 ZeroGPU 配额限制（匿名访客大约每几小时只有几分钟 GPU 时间，复杂图可能一次就耗尽）。
配额用尽时应用会直接显示 Space 的提示；在 Settings → Advanced 里填自己的 `hf_` token 可以获得
PRO 配额，或者改用本地模型 / 自己的 vLLM 服务。

### 方式三：自己的 vLLM 服务

在按模型卡启动 vLLM 后（`--served-model-name Unlimited-SVG`），在
**Settings → Advanced → OpenAI-compatible endpoint** 里填 `http://127.0.0.1:10000/v1` 即可。

## 使用

1. 拖入或粘贴图片（自动开始转换）；
2. 等 SVG 画完，右侧可切到 **Code** 查看源码；
3. `Cmd/Ctrl + S` 保存，或点 **Copy** 复制 SVG 代码。

小贴士：

- **温度**：CAD / 图表 / 需要精确还原的图用 `0`；照片、插画可以试 `0.5–0.8` 让笔触更活泼。
- **Max tokens**：默认 8192；元素特别多的图建议 16000 以上，配合"自动续画"。

## 资源占用（为什么它不会再把机器拖死）

本地推理是一块 6.7 GB 的权重常驻内存，工程上做了几件事让它"不打扰"：

- **流式加载**：从 safetensors 逐张量拷进已分配好的模型，峰值 ≈ 权重本身；
  不再同时持有「state_dict 副本 + 模型」两份（旧实现峰值会到 20 GB）。
- **单进程**：同一时间只允许一个推理进程；崩溃或强退遗留的进程，下次启动会用 pid 文件清理掉。
- **让出 CPU**：推理线程数封顶「核心数 − 2」，进程 nice 值调低；MPS 分配上限设为 60%，
  避免把系统拖进 swap（swap 风暴才是"音乐卡住、打字延迟"的元凶）。
- **内存闸门**：开跑前检查可用内存（1024 分辨率约 9 GB，2048 约 13 GB），不够就直接报错并建议切云端，
  而不是硬撑到系统卡死。

云端模式不占本地内存；只有本地模型会下载并常驻。

## 从源码构建

需要 Node.js 20+、Rust 1.92+。

```bash
npm install
npm run fetch-uv          # 下载当前平台的 uv 二进制到 src-tauri/binaries/
npm run tauri dev         # 开发模式
npm run tauri build       # 产出安装包到 src-tauri/target/release/bundle/
```

macOS 发布版需要签名与公证：

```bash
export APPLE_SIGNING_IDENTITY="Developer ID Application: Your Name (TEAMID)"
export APPLE_ID="you@example.com"
export APPLE_PASSWORD="app-specific-password"   # appleid.apple.com 生成的 App 专用密码
export APPLE_TEAM_ID="TEAMID"
npm run tauri build                              # 构建时自动签名并公证 .app
```

如果只构建了 `--bundles app`，可以手动补公证：

```bash
ditto -c -k --keepParent "SVG Forge.app" app.zip
xcrun notarytool submit app.zip --keychain-profile svgforge --wait
xcrun stapler staple "SVG Forge.app"
```

Windows 安装包由 GitHub Actions 在 `windows-latest` 上构建（见 `.github/workflows/release.yml`）。

## 项目结构

```
src/                     React + TypeScript 界面（拖拽、流式预览、代码视图）
src/lib/api.ts           Tauri 命令与事件的类型化封装
src-tauri/src/           Rust 后端
  convert.rs             三种推理后端 + 续画逻辑 + SVG 抽取
  engine.rs              uv/Python 环境安装、模型下载、常驻推理进程
  model.rs               断点续传下载器（ModelScope / hf-mirror）
src-tauri/engine/        本地推理脚本（transformers + MPS/CUDA/CPU）
```

## 致谢与许可

- 模型：[baidu/Unlimited-SVG](https://huggingface.co/baidu/Unlimited-SVG)（MIT），
  权重不随本仓库分发，由客户端按需下载。
- 应用本体：[MIT](LICENSE)。
- 第三方组件见 [THIRD-PARTY.md](THIRD-PARTY.md)。
