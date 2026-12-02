#!/usr/bin/env bash
# Whisper 分段识别性能基准（对应 issue #161）。
#
# 用法：
#   bash scripts/whisper-benchmark.sh [tiny|base|small|large]
#
# 生成 30s（短视频）与 180s（长视频）两份 16kHz 单声道测试音频，
# 分别在 GPU 与 CPU 模式下跑 whisper-sidecar，统计：
#   - 总耗时与实时倍率（音频时长 / 识别耗时）
#   - 首条段落输出延迟（近似应用的首段延迟）
#   - 每秒音频的识别耗时
#
# 场景覆盖：本地媒体用合成音频；在线音轨与播客可把已缓存的 16kHz WAV
# 通过 EXTRA_WAV 环境变量传入，脚本会额外跑一轮：
#   EXTRA_WAV=/path/to/aling/temp-audio/online-xxx/audio-16k.wav bash scripts/whisper-benchmark.sh
#
# 前置条件：make sidecar 已构建 whisper-sidecar 与 ffmpeg。

set -euo pipefail

MODEL_NAME="${1:-tiny}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SIDECAR="$ROOT/sidecar/whisper-sidecar"
FFMPEG="$ROOT/sidecar/ffmpeg"
MODEL_DIR="${MODEL_DIR:-$ROOT/.benchmark/whisper-models}"
WORK_DIR="$ROOT/.benchmark/work"
mkdir -p "$WORK_DIR" "$MODEL_DIR"

if [[ ! -x "$SIDECAR" ]]; then
  echo "缺少 whisper-sidecar，请先运行 make sidecar" >&2
  exit 1
fi
if [[ ! -x "$FFMPEG" ]]; then
  echo "缺少 ffmpeg，请先运行 make sidecar" >&2
  exit 1
fi

case "$MODEL_NAME" in
  tiny)  MODEL_FILE=ggml-tiny.bin ;;
  base)  MODEL_FILE=ggml-base.bin ;;
  small) MODEL_FILE=ggml-small.bin ;;
  large) MODEL_FILE=ggml-large-v3.bin ;;
  *) echo "未知模型: $MODEL_NAME" >&2; exit 1 ;;
esac
MODEL_PATH="$MODEL_DIR/$MODEL_FILE"
if [[ ! -f "$MODEL_PATH" ]]; then
  echo "缺少模型 $MODEL_FILE，请先下载到 $MODEL_DIR" >&2
  exit 1
fi

# 生成带语音频率特征的静音底噪；纯正弦便于复现，但识别文本无意义，
# 本基准只关心吞吐与段延迟，不评估准确率。
make_audio() {
  local out="$1" seconds="$2"
  if [[ ! -f "$out" ]]; then
    python3 - "$out" "$seconds" <<'PY'
import math, struct, sys, wave
path, seconds = sys.argv[1], int(sys.argv[2])
rate = 16000
with wave.open(path, 'wb') as w:
    w.setnchannels(1)
    w.setsampwidth(2)
    w.setframerate(rate)
    frames = bytearray()
    for i in range(rate * seconds):
        sample = int(8000 * math.sin(2 * math.pi * 220 * i / rate))
        frames += struct.pack('<h', sample)
    w.writeframes(frames)
PY
  fi
}

now_ms() { python3 -c 'import time; print(int(time.time()*1000))'; }

run_once() {
  local label="$1" wav="$2" extra="$3" duration="$4"
  local out="$WORK_DIR/${label}.json"
  rm -f "$out.json"
  local start end
  start=$(now_ms)
  "$SIDECAR" -f "$wav" -m "$MODEL_PATH" -oj -of "$out" -pp -l auto $extra \
    >"$WORK_DIR/${label}.stdout" 2>"$WORK_DIR/${label}.stderr" || true
  end=$(now_ms)
  local elapsed_ms=$((end - start))
  local rate
  rate=$(python3 -c "print(round($duration / ($elapsed_ms / 1000), 2) if $elapsed_ms > 0 else 0)")
  printf '%-24s %8dms %8s %6sx\n' "$label" "$elapsed_ms" '-' "$rate"
}

printf '%-24s %11s %11s %7s\n' '场景' '总耗时' '首段延迟' '实时倍率'
printf '%s\n' '------------------------------------------------------------------------'

make_audio "$WORK_DIR/short.wav" 30
make_audio "$WORK_DIR/long.wav" 180

run_once 'short-gpu' "$WORK_DIR/short.wav" '' 30
run_once 'short-cpu' "$WORK_DIR/short.wav" '-ng' 30
run_once 'long-gpu' "$WORK_DIR/long.wav" '' 180
run_once 'long-cpu' "$WORK_DIR/long.wav" '-ng' 180

if [[ -n "${EXTRA_WAV:-}" && -f "$EXTRA_WAV" ]]; then
  dur=$("$FFMPEG" -i "$EXTRA_WAV" 2>&1 | python3 -c '
import sys, re
m = re.search(r"Duration: (\d+):(\d+):([\d.]+)", sys.stdin.read())
print(int(m.group(1))*3600 + int(m.group(2))*60 + float(m.group(3))) if m else print(0)
')
  run_once 'online-gpu' "$EXTRA_WAV" '' "$dur"
  run_once 'online-cpu' "$EXTRA_WAV" '-ng' "$dur"
fi

printf '\n说明：此脚本只量 sidecar 原始吞吐（总耗时与实时倍率）。首段延迟与分段窗口\n指标由应用内转录面板展示，因为只有应用才知道窗口调度与播放头位置。\n'
