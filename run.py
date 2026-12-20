import os
import errno
from pathlib import Path
import socket
import sys
import threading
import webbrowser

# This distribution is a local desktop application only.
for key in ("CM_ORIGIN", "CM_ALT_ORIGIN", "CM_PUBLIC", "AND_OPENAI_APP", "AND_GITHUB_APP",
            "AND_GITHUB_PRIVATE_KEY", "AND_INVITES", "CONTAINER_APP_NAME", "WEBSITE_SITE_NAME"):
    os.environ.pop(key, None)

if not getattr(sys, "frozen", False):
    os.environ.setdefault("HF_HOME", str(Path(__file__).resolve().parent / ".cache" / "hf"))
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")

import uvicorn
from server import main

app = main.app

if __name__ == "__main__":
    if "--check" in sys.argv:
        from server import speech, voice, oleksa

        print("Recognition:", speech.recognize(), speech.hardware()["model"])
        if getattr(sys, "frozen", False):
            if speech.hardware()["model"] != "parakeet-tdt-0.6b-v3":
                raise RuntimeError("Offline recognizer check failed")
            wav = oleksa.read(voice.normalize("Перевірка голосу."))
            if not wav.startswith(b"RIFF") or len(wav) < 8000:
                raise RuntimeError("Offline voice check failed")
            print("Local speech OK")
    else:
        main.native = True
        host = "127.0.0.1"
        port = int(os.environ.get("CM_PORT", "8779"))
        sock = socket.socket()
        # Keep running older And sessions intact during a side-by-side update.
        ports = [port] if "CM_PORT" in os.environ else [port, *range(8765, 8777), 0]
        for candidate in ports:
            try:
                sock.bind((host, candidate))
                port = sock.getsockname()[1]
                break
            except OSError as error:
                if error.errno != errno.EADDRINUSE or candidate == ports[-1]:
                    raise
        url = f"http://{host}:{port}"
        print(f"And | {url} | Ctrl+C to stop")
        if "--no-browser" not in sys.argv:
            threading.Timer(1.4, webbrowser.open, (url,)).start()
        server = uvicorn.Server(
            uvicorn.Config(
                app,
                host=host,
                port=port,
                ws="websockets-sansio",
                ws_max_size=8192,
                proxy_headers=False,
                access_log=False,
            )
        )
        server.run(sockets=[sock])
