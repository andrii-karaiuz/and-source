"""Prepare the offline Windows speech models. Only used at build time."""

import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import urllib.request


BUILD = Path(__file__).resolve().parents[1] / "build"
VOICE = "https://huggingface.co/RomanStasyshyn/uk_UA-oleksa-high/resolve/131603719a8377d2fcaec28649a53c8aedce70c1"
SPEECH = "https://huggingface.co/tommyfara/testo-parakeet-tdt-0.6b-v3-int8/resolve/366889741c9db85c2977566622355c1887b1feb5"
PARAKEET = {
    "README.md": "481a60b633e6e5dfcca30c780b48d4b595350567fe3fca4b0714991056f0dbba",
    "tokens.txt": "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d",
    "joiner.int8.onnx": "36e6937a81e01f7d63c1cfed941ffca1e11bf62c2824f337acd54c6c736dd32a",
    "decoder.int8.onnx": "167873a811f683e6ce94204887954297e77a2c6604a5121dcc234394a7fbfe3e",
    "encoder.int8.onnx": "56ec55491b86524bc4534123913ab7cd99c20db85835850a1484718d2c92f583",
}


def digest(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def fetch(folder, name, url, expected):
    path = folder / name
    if path.is_file() and digest(path) == expected:
        return path
    folder.mkdir(exist_ok=True, parents=True)
    temp = folder / (name + ".part")
    with urllib.request.urlopen(url, timeout=120) as response, temp.open("wb") as out:
        shutil.copyfileobj(response, out)
    if digest(temp) != expected:
        raise ValueError(f"Unexpected SHA-256 for {name}")
    temp.replace(path)
    return path


def prepare():
    for name, expected in PARAKEET.items():
        fetch(BUILD / "parakeet", name, SPEECH + "/" + name, expected)
    cache = BUILD / "voice-preview"
    voice = BUILD / "voice"
    voice.mkdir(exist_ok=True)
    for name, url, expected in [
        (
            "Oleksa.onnx",
            VOICE + "/Oleksa.onnx",
            "e5524d8d6b3685abd6daa616edae22c782b1eaa1541c0e5922183cf5f2d155b7",
        ),
        (
            "Oleksa.onnx.json",
            VOICE + "/Oleksa.onnx.json",
            "b16a59931bdcdca44c85bd2b1cdc4094bae8f22d68f9456a3209734731247e5d",
        ),
        (
            "Apache-2.0.txt",
            "https://www.apache.org/licenses/LICENSE-2.0.txt",
            "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30",
        ),
        (
            "eSpeak-COPYING.txt",
            "https://raw.githubusercontent.com/espeak-ng/espeak-ng/1.52.0/COPYING",
            "8ceb4b9ee5adedde47b31e975c1d90c73ad27b6b165a1dcd80c7c545eb65b903",
        ),
        (
            "espeak-ng-1.52.0-source.zip",
            "https://codeload.github.com/espeak-ng/espeak-ng/zip/refs/tags/1.52.0",
            "b4517592e3cbc43703bb1c782702eafb98097659e0b7e96e69c32ee32ae5003a",
        ),
    ]:
        shutil.copyfile(fetch(cache, name, url, expected), voice / name)
    msi = fetch(
        cache,
        "espeak-ng.msi",
        "https://github.com/espeak-ng/espeak-ng/releases/download/1.52.0/espeak-ng.msi",
        "7f673c709ea5dd579d3b5ebb98688cc575328a6ab7438d2bc405b88cedaeafb9",
    )
    extracted = cache / "espeak" / "eSpeak NG"
    if not (extracted / "espeak-ng.exe").is_file():
        # Administrative extraction to the build cache, not a machine-wide install.
        subprocess.run(
            [
                Path(os.environ["WINDIR"]) / "System32/msiexec.exe",
                "/a",
                msi,
                "/qn",
                "/norestart",
                f"TARGETDIR={extracted.parent}",
            ],
            check=True,
        )
    shutil.copytree(extracted, voice / "espeak", dirs_exist_ok=True)


if __name__ == "__main__":
    prepare()
