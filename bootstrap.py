"""Install local dependencies and build the web client on Windows."""
import hashlib
import os
from pathlib import Path
import shutil
import struct
import subprocess
import sys

os.chdir(Path(__file__).resolve().parent)
if sys.version_info[:2] != (3, 13) or struct.calcsize("P") != 8 or sys.prefix == sys.base_prefix:
    raise SystemExit("Expected Python 3.13 x64 in .venv")
npm = shutil.which("npm.cmd")
node = shutil.which("node.exe")
if not npm or not node or int(subprocess.check_output([node, "-p", "process.versions.node.split('.')[0]"])) < 24:
    raise SystemExit("Install Node.js 24 LTS or newer with npm and restart VS Code.")


def install(stamp, files, command, check):
    marker = Path(stamp)
    digest = hashlib.sha256(b"".join(Path(f).read_bytes() for f in files)).hexdigest()
    if not (marker.exists() and marker.read_text() == digest and Path(check).exists()):
        subprocess.run(command, check=True)
        marker.write_text(digest)


install(".venv/and-requirements", ["requirements.txt"],
        [sys.executable, "-m", "pip", "install", "--disable-pip-version-check", "-r", "requirements.txt"],
        ".venv/Lib/site-packages/fastapi")
install("node_modules/.and-lock", ["package.json", "package-lock.json"],
        [npm, "ci", "--no-audit", "--no-fund"], "node_modules/.bin/vite.cmd")
subprocess.run([npm, "run", "build"], check=True)
