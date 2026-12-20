"""Open only server-generated provider URLs in the user's normal browser."""

import os
from pathlib import Path
import subprocess
import webbrowser


def authorize(url):
    if not url.startswith("https://auth.openai.com/api/accounts/authorize?"):
        raise ValueError("Unexpected authorization host")
    if os.name == "nt":
        for root in ("PROGRAMFILES", "LOCALAPPDATA", "PROGRAMFILES(X86)"):
            if not os.getenv(root):
                continue
            chrome = Path(os.environ[root]) / "Google/Chrome/Application/chrome.exe"
            if chrome.is_file():
                try:
                    subprocess.Popen([str(chrome), url], close_fds=True)
                    return True
                except OSError:
                    pass
    return webbrowser.open_new_tab(url)
