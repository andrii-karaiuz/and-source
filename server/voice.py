"""Read answers locally in Ukrainian, with Windows speech as a fallback."""

import asyncio
import re
import sys
from functools import lru_cache
from . import oleksa

SPEAKER = "Microsoft Pavel"
_lock = asyncio.Lock()

_DIGITS = "нуль один два три чотири п'ять шість сім вісім дев'ять десять одинадцять дванадцять тринадцять чотирнадцять п'ятнадцять шістнадцять сімнадцять вісімнадцять дев'ятнадцять".split()
_TENS = "- - двадцять тридцять сорок п'ятдесят шістдесят сімдесят вісімдесят дев'яносто".split()
_HUNDREDS = "- сто двісті триста чотириста п'ятсот шістсот сімсот вісімсот дев'ятсот".split()
_LETTERS = dict(
    zip(
        "abcdefghijklmnopqrstuvwxyz",
        "ей бі сі ді і еф джі ейч ай джей кей ел ем ен о пі к'ю ар ес ті ю ві дабл-ю ікс вай зет".split(),
    )
)
_TERMS = {
    "api": "ей пі ай",
    "sql": "ес к'ю ел",
    "python": "пайтон",
    "javascript": "джаваскрипт",
    "typescript": "тайпскрипт",
    "react": "реакт",
    "github": "гітхаб",
    "git": "гіт",
    "docker": "докер",
    "chatgpt": "чат джі пі ті",
    "and": "енд",
    "deploy": "деплой",
    "archive": "архайв",
    "hashlib": "хешліб",
    "zipfile": "зіп файл",
    "subprocess": "сабпроцес",
    "runtime": "рантайм",
    "server": "сервер",
    "main": "мейн",
    "scripts": "скріптс",
    "src": "сорс",
    "app": "еп",
    "auth": "ос",
    "login": "логін",
    "class": "клас",
    "return": "рітерн",
    "index": "індекс",
    "package": "пекедж",
    "config": "конфіг",
    "workflow": "воркфлоу",
    "readme": "рідмі",
    "build": "білд",
    "dockerfile": "докер файл",
    "actions": "екшнс",
    "azure": "ажур",
    "token": "токен",
    "get": "гет",
    "set": "сет",
    "user": "юзер",
    "file": "файл",
    "files": "файли",
    "path": "пас",
    "code": "код",
    "node": "ноуд",
    "branch": "бранч",
    "commit": "коміт",
    "fastapi": "фаст ей пі ай",
    "json": "джейсон",
    "yaml": "ямл",
    "yml": "ямл",
    "http": "ейч ті ті пі",
    "https": "ейч ті ті пі ес",
    "url": "ю ар ел",
    "html": "ейч ті ем ел",
    "css": "сі ес ес",
    "jwt": "джей дабл ю ті",
    "oauth": "оу ос",
    "uuid": "ю ю ай ді",
    "sha": "ша",
    "id": "ай ді",
    "pid": "пі ай ді",
    "cli": "сі ел ай",
    "zip": "зіп",
    "py": "пай",
    "js": "джей ес",
    "ts": "ті ес",
    "tsx": "ті ес ікс",
    "jsx": "джей ес ікс",
    "pdf": "пі ді еф",
    "md": "ем ді",
    "txt": "ті ікс ті",
    "env": "енв",
    "exe": "екзе",
    "vs": "ві ес",
    "ai": "ей ай",
    "php": "пі ейч пі",
    "mysql": "май ес к'ю ел",
    "postgresql": "постгрес к'ю ел",
    "linux": "лінукс",
    "windows": "віндовс",
}
# Approximate unfamiliar words as a whole. Only pronounce initials letter by letter.
_SOUNDS = str.maketrans(
    dict(
        zip("abcdefghijklmnopqrstuvwxyz", "а б к д е ф г х і дж к л м н о п к р с т у в в кс й з".split())
    )
)


def _word(match):
    raw = match.group()
    word = raw.lower()
    if word in _TERMS:
        return _TERMS[word]
    if len(word) <= 2 or (raw.isupper() and len(raw) <= 5):
        return " ".join(_LETTERS[c] for c in word)
    parts = re.findall(r"[A-Z]+(?=[A-Z][a-z])|[A-Z]?[a-z]+|[A-Z]+", raw)
    if len(parts) > 1:
        return " ".join(re.sub("[a-zA-Z]+", _word, part) for part in parts)
    for group, sound in (
        ("tion", "шн"),
        ("ph", "ф"),
        ("ch", "ч"),
        ("sh", "ш"),
        ("ck", "к"),
        ("th", "т"),
        ("ee", "і"),
        ("oo", "у"),
        ("ou", "ау"),
        ("qu", "кв"),
    ):
        word = word.replace(group, sound)
    return word.translate(_SOUNDS)


def _pavel(voices):
    return next((v for v in voices if v.display_name == SPEAKER and v.language == "ru-RU"), None)


@lru_cache
def available():
    return oleksa.installed() or _windows_available()


@lru_cache
def _windows_available():
    if sys.platform != "win32":
        return False
    try:
        from winrt.windows.media.speechsynthesis import SpeechSynthesizer
        from winrt.windows.storage.streams import DataReader

        return DataReader is not None and _pavel(SpeechSynthesizer.all_voices) is not None
    except (ImportError, OSError, RuntimeError):
        return False


def _number(match):
    text = match.group()
    if len(text) > 3 or (len(text) > 1 and text.startswith("0")):
        return " ".join(_DIGITS[int(c)] for c in text)
    n = int(text)
    words = []
    if n >= 100:
        words.append(_HUNDREDS[n // 100])
        n %= 100
    if n >= 20:
        words.append(_TENS[n // 10])
        n %= 10
    if n or not words:
        words.append(_DIGITS[n])
    return " ".join(words)


def normalize(text):
    text = text.replace("’", "'")
    text = re.sub(r"\[([^\]]+)\]\(https?://[^\s)]+\)", r"\1", text)
    # Standalone source citations repeat the path and line ranges in the UI.
    text = re.sub(r"\[[^\]\n]*\.\w{1,8}(?::\d+|#L\d+)(?:[-–]L?\d+)?\]", "", text)
    text = re.sub(r"https?://\S+", "посилання", text)
    text = re.sub(r"(?<=\d)\s*дж\b", " джоулів", text, flags=re.I)
    text = re.sub(
        r"(\.\w{1,8})(?::|#L)(\d+)(?:[-–]L?(\d+))?",
        lambda m: m[1] + (" рядки від " + m[2] + " до " + m[3] if m[3] else " рядок " + m[2]),
        text,
    )
    text = re.sub(r"(?<=[a-zA-Z0-9])\.(?=[a-zA-Z])", " крапка ", text)
    text = re.sub(r"(?<=[a-zA-Z0-9])[/\\_-](?=[a-zA-Z0-9])", " ", text)
    text = re.sub(r"^\s*(\d{1,2})[.)]\s+", r"\1, ", text)
    text = re.sub("[δΔ]", "дельта ", text).replace("=", " дорівнює ").replace("+", " плюс ")
    text = re.sub(r"−|(?<=\d)\s*[-–]\s*(?=\d)|(?<=[a-zA-Z])\s+-\s+(?=[a-zA-Z])", " мінус ", text)
    text = re.sub(r"([a-zA-Z])(?=\d)", r"\1 ", text)
    text = re.sub(r"\d+", _number, text)
    text = re.sub(r"[a-zA-Z]+", _word, text).lower()
    text = re.sub(r"[^а-щьюяєіїґ\u0301' ,.?!:;—-]", " ", text)
    text = re.sub(r"\s+([,.!?])", r"\1", text)
    return " ".join(text.split())


# Pavel can omit Ukrainian letters outside his alphabet. Substitute approximate
# sounds only for synthesis. Chat text and model context remain unchanged.
_PHONETICS = str.maketrans({"і": "и", "и": "ы", "ї": "йи", "є": "йэ", "е": "э", "ґ": "г", "'": "ъ"})


async def synthesize(text):
    spoken = normalize(text)
    if not re.search("[а-щьюяєіїґ]", spoken):
        return b""
    if len(spoken) > 550:
        raise ValueError("Fragment too long")

    if oleksa.installed():
        try:
            return await asyncio.to_thread(oleksa.read, spoken)
        except Exception:
            if not _windows_available():
                raise

    from winrt.windows.media.speechsynthesis import SpeechSynthesizer
    from winrt.windows.storage.streams import DataReader

    async with _lock:
        selected = _pavel(SpeechSynthesizer.all_voices)
        if selected is None:
            raise RuntimeError("Microsoft Pavel is unavailable")
        with SpeechSynthesizer() as synth:
            synth.voice = selected
            with await synth.synthesize_text_to_stream_async(spoken.translate(_PHONETICS)) as stream:
                with DataReader(stream) as reader:
                    size = stream.size
                    if not size or await reader.load_async(size) != size:
                        raise ValueError("Incomplete speech stream")
                    data = bytearray(size)
                    reader.read_bytes(data)
                    return bytes(data)
