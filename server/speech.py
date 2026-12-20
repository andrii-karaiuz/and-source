"""16 kHz mono PCM. Bound memory independently for each live speaker."""

import asyncio
from collections import deque
from dataclasses import dataclass
import os
from pathlib import Path
import re
import sys
import threading

import numpy as np
from fastapi import WebSocketDisconnect

RATE = 16000
_guard = threading.Lock()
_model = None
_preview_model = None
_parakeet = None
_parakeet_failed = False
_device = None
_assets = (
    Path(sys._MEIPASS) if getattr(sys, "frozen", False) else Path(__file__).resolve().parents[1] / "build"
)


def _default_model():
    if os.getenv("CM_WHISPER"):
        return os.environ["CM_WHISPER"]
    if not os.getenv("CM_ORIGIN") and (_assets / "whisper-small" / "model.bin").is_file():
        return "small"
    return "base"


def _use_parakeet():
    if _parakeet_failed or os.getenv("CM_ORIGIN") or os.getenv("CM_WHISPER"):
        return False
    if _parakeet is not None:
        return True
    root = _assets / "parakeet"
    return all(
        (root / f).is_file()
        for f in ("encoder.int8.onnx", "decoder.int8.onnx", "joiner.int8.onnx", "tokens.txt")
    )


def _local_speech(audio, language, preview):
    global _parakeet
    from faster_whisper.vad import VadOptions, get_speech_timestamps

    if _parakeet is None:
        from sherpa_onnx import OfflineRecognizer

        root = _assets / "parakeet"
        _parakeet = OfflineRecognizer.from_transducer(
            encoder=str(root / "encoder.int8.onnx"),
            decoder=str(root / "decoder.int8.onnx"),
            joiner=str(root / "joiner.int8.onnx"),
            tokens=str(root / "tokens.txt"),
            model_type="nemo_transducer",
            num_threads=min(4, os.cpu_count() or 2),
        )
    if audio is None:
        return "cpu"
    if preview:
        audio = np.pad(audio, (0, RATE // 5))
    # Retain the silence and noise filter used by Whisper. Each inference has
    # a fresh stream, so drafts, microphones and sessions never share a prefix.
    speech = get_speech_timestamps(
        audio, VadOptions(min_speech_duration_ms=140, min_silence_duration_ms=450)
    )
    text = ""
    if speech:
        stream = _parakeet.create_stream()
        stream.accept_waveform(RATE, audio[speech[0]["start"] : speech[-1]["end"]])
        _parakeet.decode_stream(stream)
        text = stream.result.text.strip()
    return dict(text=text, language=language, device="cpu")


def hardware():
    import ctranslate2

    try:
        gpu = ctranslate2.get_cuda_device_count() > 0
    except RuntimeError:
        gpu = False
    if _use_parakeet():
        return dict(cpu=os.cpu_count(), gpu=gpu, device="cpu", model="parakeet-tdt-0.6b-v3")
    return dict(cpu=os.cpu_count(), gpu=gpu, device=_device, model=_default_model())


def load(cpu=False):
    global _model, _device
    from faster_whisper import WhisperModel

    if _model and (not cpu or _device == "cpu"):
        return _device
    hw = hardware()
    size = _default_model()
    bundled = _assets / ("whisper-" + size)
    if size in ("base", "small") and (bundled / "model.bin").is_file():
        size = str(bundled)
    if hw["gpu"] and not cpu and os.getenv("CM_DEVICE") != "cpu":
        try:
            candidate = WhisperModel(size, device="cuda", compute_type="int8_float16")
            # A driver alone doesn't guarantee that cuBLAS can run inference.
            list(candidate.transcribe(np.zeros(RATE, dtype=np.float32), language="en", beam_size=1)[0])
            _model, _device = candidate, "cuda"
            return _device
        except (RuntimeError, ValueError, OSError):
            pass
    _model = WhisperModel(
        size, device="cpu", compute_type="int8", cpu_threads=max(1, min(8, (os.cpu_count() or 2) // 2))
    )
    _device = "cpu"
    return _device


_UK_LETTERS = re.compile("[а-щьюяєіїґ]", re.I)
_OTHER_SPELLING = re.compile(r"<unk>|[ыэёъ]", re.I)
_TECH = re.compile(
    r"(?:[A-Z][A-Z0-9+#.]{1,}|[a-zA-Z]+[a-z][A-Z]\w*|(?i:git|github|python|java|javascript|"
    r"typescript|react|node|docker|html|css|sql|api|http|https|azure|linux|windows|fastapi|c\+\+|c#))"
)


def _technical(text):
    return bool(_TECH.fullmatch(text.strip(" \t\n.,!?…")))


def _language_mismatch(text):
    return bool(_OTHER_SPELLING.search(text)) or (
        not _UK_LETTERS.search(text) and any(c.isalpha() for c in text) and not _technical(text)
    )


def _verify_ukrainian(text):
    # Parakeet infers the language anew for every segment. Even a plausible
    # Cyrillic word can be a different language when there is little context.
    return bool(text) and (
        _language_mismatch(text)
        or (len(text.split()) <= 3 and not _technical(text) and not re.search("[іїєґ]", text, re.I))
    )


def recognize(audio=None, language=None, *, preview=False):
    global _parakeet_failed, _parakeet
    # Drafts may be skipped under load. Completed phrases must always be transcribed.
    if preview and _guard.locked():
        return None
    with _guard:
        if _use_parakeet():
            try:
                result = _local_speech(audio, language, preview)
            except Exception:
                # Retry this very segment with bundled Whisper on engine failure.
                _parakeet_failed = True
                _parakeet = None
            else:
                if audio is None or language != "uk":
                    return result
                text = result["text"]
                if preview:
                    # An ambiguous partial must not be committed to the conversation.
                    return None if _language_mismatch(text) else result
                if not _verify_ukrainian(text):
                    return result
                # Re-decode the original PCM, never translate the guessed words.
                try:
                    checked = _whisper(audio, "uk", False)
                except (RuntimeError, OSError, ValueError):
                    checked = None
                if checked and checked["text"] and not _language_mismatch(checked["text"]):
                    return checked
                return dict(result, text="") if _language_mismatch(text) else result
        return _whisper(audio, language, preview)


def _whisper(audio, language, preview):
        global _preview_model
        load()
        if audio is None:
            return _device
        model = _model
        fast = _assets / "whisper-base"
        if (
            preview
            and _device == "cpu"
            and _default_model() == "small"
            and (fast / "model.bin").is_file()
        ):
            if _preview_model is None:
                from faster_whisper import WhisperModel

                _preview_model = WhisperModel(
                    str(fast), device="cpu", compute_type="int8", cpu_threads=min(6, os.cpu_count() or 2)
                )
            model = _preview_model
        options = dict(
            language=language,
            beam_size=4 if language == "uk" else 2,
            temperature=0.0,
            without_timestamps=True,
            vad_filter=True,
            condition_on_previous_text=False,
            vad_parameters=dict(min_silence_duration_ms=450, min_speech_duration_ms=140),
            hotwords=(
                "демонстрація екрана, пошарити екран, поясніть, авторизація, проєкт, код, база даних, API, SQL, GitHub, TypeScript, Python"
                if language == "uk"
                else "API SQL Git TypeScript React Python JavaScript Docker Azure C# FastAPI VS Code"
            ),
        )
        if preview:
            # A short tail lets Silero see the end of the latest word without
            # waiting for the speaker to stop. This padding never enters the stream.
            audio = np.pad(audio, (0, RATE // 5))
            options.update(beam_size=1, hotwords=None, max_new_tokens=12 + int(len(audio) / RATE * 10))
        elif language == "uk":
            # Avoid biasing a short greeting or question toward the programming glossary.
            options.update(beam_size=2, max_new_tokens=12 + int(len(audio) / RATE * 10))
            if len(audio) <= 4 * RATE:
                options["hotwords"] = None
        try:
            segments, info = model.transcribe(audio, **options)
            text = "".join(s.text for s in segments)
        except RuntimeError:
            if _device != "cuda":
                raise
            load(cpu=True)
            segments, info = _model.transcribe(audio, **options)
            text = "".join(s.text for s in segments)
        return dict(text=text.strip(), language=info.language, device=_device)


class Phrases:
    """Energy gate with pre-roll and trailing silence, followed by Silero VAD."""

    def __init__(self):
        self.pre = deque(maxlen=5)
        self.frames = []
        self.quiet = 0
        self.elapsed = 0

    def feed(self, pcm):
        frame = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768
        voiced = np.mean(frame**2) > 0.004**2
        if not self.frames and not voiced:
            self.pre.append(frame)
            return
        if not self.frames:
            self.frames.extend(self.pre)
            self.pre.clear()
        self.frames.append(frame)
        self.elapsed += len(frame)
        self.quiet = 0 if voiced else self.quiet + len(frame)
        forced = len(self.frames) >= 240
        if self.quiet >= RATE * 0.72 or forced:
            data = np.concatenate(self.frames)
            self.frames.clear()
            # Keep the silence timer running after a forced split. Otherwise a
            # pause at exactly this boundary could leave a partial text pending.
            if forced:
                self.frames.append(np.zeros_like(frame))
            self.quiet = 0
            self.elapsed = 0
            return data, forced


@dataclass
class Snapshot:
    audio: np.ndarray
    ending: bool = False
    result: dict | None = None


async def listen(ws, language, valid=lambda: True, *, live=False):
    # Never build a backlog of partials. A single consumer prioritizes complete
    # segments and samples only the newest available draft between them.
    queue = deque()
    phrases = Phrases()
    wake = asyncio.Event()
    draft = ending = None
    active = False
    first_preview = int(0.60 * RATE)
    next_preview = first_preview

    async def receive():
        nonlocal draft, ending, active, next_preview
        while True:
            pcm = await ws.receive_bytes()
            if not valid():
                await ws.close(code=1008)
                return
            if len(pcm) != 2048:
                raise ValueError()
            phrase = phrases.feed(pcm)
            if phrase:
                if len(queue) >= 6:
                    raise asyncio.QueueFull()
                audio, forced = phrase
                queue.append((ending if ending is not None and not forced else Snapshot(audio), forced))
                draft = ending = None
                next_preview = first_preview
                active = forced
                wake.set()
            elif live and phrases.elapsed and not phrases.quiet:
                # The speaker resumed before the pause threshold.
                if ending is not None:
                    draft = ending = None
                if not active:
                    active = True
                    wake.set()
                if phrases.elapsed >= next_preview:
                    draft = Snapshot(np.concatenate(phrases.frames))
                    next_preview = phrases.elapsed + int(0.50 * RATE)
                    wake.set()
            elif live and ending is None and phrases.elapsed > phrases.quiet >= RATE * 0.3:
                # Start the accurate pass during the pause, but do not seal the
                # turn until the gate confirms silence. Reuse this exact result
                # only if no new voice frame has arrived in the meantime.
                draft = ending = Snapshot(np.concatenate(phrases.frames), ending=True)
                wake.set()

    async def transcribe():
        nonlocal draft
        device = await asyncio.to_thread(recognize)
        await ws.send_json({"device": device})
        announced = False
        last_language = None
        while True:
            await wake.wait()
            wake.clear()
            while queue:
                segment, forced = queue.popleft()
                if segment.result is not None:
                    result = segment.result
                elif not segment.audio.any():
                    result = dict(text="")
                else:
                    result = await asyncio.to_thread(recognize, segment.audio, language)
                if not valid():
                    return
                if result["text"]:
                    last_language = result.get("language")
                # A forced split commits a fixed prefix, but it is not a question boundary.
                await ws.send_json(dict(result, partial=forced, committed=forced))
                announced = forced
            if live and active and not announced:
                announced = True
                await ws.send_json({"stage": "recognizing"})
            if draft is not None:
                snapshot, draft = draft, None
                # Language detection is unreliable on very short snippets. The final
                # pass still uses the user's original language preference.
                hint = language
                if not snapshot.ending and len(snapshot.audio) < 2.5 * RATE:
                    hint = language or last_language or "uk"
                result = await asyncio.to_thread(
                    recognize, snapshot.audio, hint, preview=not snapshot.ending
                )
                snapshot.result = result
                if (result and result["text"] and not queue and valid()
                    and (not snapshot.ending or snapshot is ending)):
                    await ws.send_json(dict(result, partial=True))

    tasks = [asyncio.create_task(fun()) for fun in (receive, transcribe)]
    try:
        done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for task in done:
            task.result()
    except WebSocketDisconnect:
        return
    except Exception as exc:
        try:
            await ws.send_json(
                {
                    "error": (
                        "Черга аудіо переповнена."
                        if isinstance(exc, asyncio.QueueFull)
                        else "Не вдалося розпізнати мовлення. Перевірте підключення звуку й модель."
                    )
                }
            )
            await ws.close(code=1011)
        except Exception:
            pass
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
