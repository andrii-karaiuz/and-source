"""Local Ukrainian speech for every answer provider. Only accepts normalized text."""

import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import threading
import wave
from functools import lru_cache

import numpy as np


ROOT = (
    Path(sys._MEIPASS) if getattr(sys, "frozen", False) else Path(__file__).resolve().parents[1] / "build"
) / "voice"
EXE = ROOT / "espeak" / "espeak-ng.exe"
MODEL = ROOT / "Oleksa.onnx"
CONFIG = ROOT / "Oleksa.onnx.json"
_lock = threading.Lock()


def installed():
    return sys.platform == "win32" and all(p.is_file() for p in (EXE, MODEL, CONFIG))


@lru_cache(maxsize=1)
def _engine():
    import onnxruntime as ort

    options = ort.SessionOptions()
    options.intra_op_num_threads = 3
    options.inter_op_num_threads = 1
    options.enable_cpu_mem_arena = False
    engine = ort.InferenceSession(str(MODEL), options, providers=["CPUExecutionProvider"])
    return engine, json.loads(CONFIG.read_text(encoding="utf-8"))


def _phonemes(text):
    # eSpeak returns one IPA line per clause, without punctuation. Restore it
    # for the voice model so it can distinguish questions, commas and full stops.
    pieces = re.findall(r"([^,.!?:;—]+)([,.!?:;—]*)", text)
    parts = [(part.strip(), mark) for part, mark in pieces if part.strip()]
    result = subprocess.run(
        [str(EXE), "-q", "--ipa", "-v", "uk", "-b", "1"],
        env=dict(os.environ, ESPEAK_DATA_PATH=str(EXE.parent)),
        input="\n".join(part for part, _ in parts).encode("utf-8"),
        capture_output=True,
        creationflags=subprocess.CREATE_NO_WINDOW,
        timeout=4,
        check=True,
    )
    lines = [line.strip() for line in result.stdout.decode("utf-8").splitlines() if line.strip()]
    if len(lines) != len(parts):
        return " ".join(lines)
    return " ".join(line + mark.replace("—", ",") for line, (_, mark) in zip(lines, parts))


def read(text):
    # A cancelled HTTP request must not start a concurrent inference on this session.
    with _lock:
        ipa = _phonemes(text)
        if not ipa:
            return b""
        engine, config = _engine()
        phonemes = config["phoneme_id_map"]
        ids = phonemes["^"] + phonemes["_"]
        for sound in ipa:
            if sound in phonemes:
                ids.extend(phonemes[sound])
                ids.extend(phonemes["_"])
        ids.extend(phonemes["$"])
        rate = config["audio"]["sample_rate"]
        audio = engine.run(
            None,
            {
                "input": np.asarray([ids], dtype=np.int64),
                "input_lengths": np.asarray([len(ids)], dtype=np.int64),
                "scales": np.asarray([0.55, 0.80, 0.62], dtype=np.float32),
            },
        )[0].reshape(-1)
        # Keep breath and consonant tails but avoid stacking long silences
        # at the boundaries of independently synthesized sentences.
        voiced = np.flatnonzero(np.abs(audio) > 0.007)
        if voiced.size:
            pad = 0.13 if text.endswith((".", "!", "?")) else 0.065
            audio = audio[max(0, voiced[0] - int(rate * 0.045)) : voiced[-1] + int(rate * pad)]
        # Keep headroom. The user's live volume stays in the browser's gain node.
        pcm = np.asarray(audio * (29500 / max(0.01, float(np.max(np.abs(audio))))), dtype="<i2")
        result = io.BytesIO()
        with wave.open(result, "wb") as output:
            output.setnchannels(1)
            output.setsampwidth(2)
            # Slightly lower register paired with the faster articulation above.
            output.setframerate(round(rate * 0.95))
            output.writeframes(pcm.tobytes())
        return result.getvalue()
