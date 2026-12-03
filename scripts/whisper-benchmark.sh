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
#
# 测试音频优先用系统 say 合成真实语音（macOS）；没有 say 时退化为正弦波，
# 此时 Whisper 切不出字幕段，首段延迟一列会显示 "-"。单次结果波动明显，
# 建议同一场景跑 3 次取中位数。
#
# 场景覆盖：本地媒体用合成音频；在线音轨与播客可把已缓存的 16kHz WAV
# 通过 EXTRA_WAV 环境变量传入，脚本会额外跑一轮：
#   EXTRA_WAV=/path/to/aling/temp-audio/online-xxx/audio-16k.wav bash scripts/whisper-benchmark.sh
#
# 前置条件：make sidecar 已构建 whisper-sidecar 与 ffmpeg；模型放在
# MODEL_DIR（默认 .benchmark/whisper-models，可指向应用数据目录）。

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

# 生成测试音频。优先用系统 say 合成真实语音（macOS），让 Whisper 能正常切出
# 字幕段，首段延迟才有意义；没有 say 时回退到正弦波，此时只有吞吐指标可信。
make_audio() {
  local out="$1" seconds="$2"
  if [[ -f "$out" ]]; then
    return
  fi
  local speech="$WORK_DIR/speech.wav"
  if [[ ! -f "$speech" ]] && command -v say >/dev/null 2>&1; then
    # 直接输出 16kHz 单声道 WAV，避免依赖 ffmpeg 对 AIFF-C 的解码支持。
    say --data-format=LEI16@16000 -o "$speech" "The quick brown fox jumps over the lazy dog. Learning a new language takes practice every day, so keep listening and repeating the sentences you hear." >/dev/null 2>&1 || true
  fi
  if [[ -s "$speech" ]]; then
    # 循环朗读直到覆盖目标时长，再裁到精确长度，保证短/长场景都有连续语音。
    local loops=$(( seconds / 10 + 1 ))
    "$FFMPEG" -nostdin -y -stream_loop "$loops" -i "$speech" -t "$seconds" \
      -ar 16000 -ac 1 -c:a pcm_s16le "$out" >/dev/null 2>&1
    return
  fi
  echo "未找到 say 命令，使用正弦波测试音；首段延迟不可信。" >&2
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
}

now_ms() { python3 -c 'import time; print(int(time.time()*1000))'; }

run_once() {
  local label="$1" wav="$2" extra="$3" duration="$4"
  local out="$WORK_DIR/${label}"
  local first_file="$WORK_DIR/${label}.first"
  rm -f "$out.json" "$first_file"
  local start end
  start=$(now_ms)
  # whisper.cpp 每产出一条字幕会往 stdout 打 "[00:00:00.000 --> ...] 文本"，
  # 用 python 逐行转发并记录第一条字幕的到达时间，作为首段延迟的近似值。
  "$SIDECAR" -f "$wav" -m "$MODEL_PATH" -oj -of "$out" -pp -l auto $extra \
    2>"$WORK_DIR/${label}.stderr" \
    | python3 -c '
import re, sys, time

log_path, first_path = sys.argv[1], sys.argv[2]
started = time.time()
first = None
with open(log_path, "w") as log:
    for line in sys.stdin:
        log.write(line)
        log.flush()
        if first is None and re.match(r"^\s*\[\d{2}:\d{2}", line):
            first = time.time() - started
            with open(first_path, "w") as fh:
                fh.write(f"{first:.2f}")
' "$WORK_DIR/${label}.stdout" "$first_file" || true
  end=$(now_ms)
  local elapsed_ms=$((end - start))
  local rate first_ms
  rate=$(python3 -c "print(round($duration / ($elapsed_ms / 1000), 2) if $elapsed_ms > 0 else 0)")
  first_ms='-'
  if [[ -s "$first_file" ]]; then
    first_ms="$(python3 -c "print(int(float(open('$first_file').read()) * 1000))")ms"
  fi
  printf '%-24s %8dms %8s %6sx\n' "$label" "$elapsed_ms" "$first_ms" "$rate"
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

printf '\n说明：首段延迟取 sidecar 第一条字幕写入 stdout 的时间，略小于应用内面板\n的首段延迟（应用还要加上音频窗口提取与事件下发）；分段调度、缓存命中与\n滞后秒数由应用转录面板展示，只有应用知道窗口与播放头位置。\n'
