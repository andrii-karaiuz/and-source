"""Single replica admission and request limits. The deployment stores only invite digests."""

from collections import defaultdict, deque
import hashlib
import json
import os
import secrets
import time
from fastapi import HTTPException

invites = json.loads(os.getenv("CM_INVITES", "{}"))
limits = defaultdict(deque)
logins = {}
COOKIE = "__Host-and"


def limit(key, maximum, window=60):
    now = time.monotonic()
    bucket = limits[key]
    while bucket and bucket[0] <= now - window:
        bucket.popleft()
    if len(bucket) >= maximum:
        raise HTTPException(429, "Забагато запитів. Повторіть через хвилину.")
    bucket.append(now)
    if len(limits) > 500:
        for k, q in list(limits.items()):
            if not q or q[-1] < now - 3600:
                del limits[k]


def identify(conn):
    record = logins.get(conn.cookies.get(COOKIE))
    if not record:
        return ""
    user, expiry = record
    return user if expiry > time.time() and user in invites else ""


def signin(code, response):
    digest = hashlib.sha256(code.encode()).hexdigest()
    user = next((name for name, value in invites.items() if secrets.compare_digest(value, digest)), None)
    if not user:
        raise HTTPException(403, "Код запрошення не підходить.")
    key = secrets.token_urlsafe(32)
    for k, (_, expiry) in list(logins.items()):
        if expiry < time.time():
            del logins[k]
    logins[key] = (user, time.time() + 43200)
    response.set_cookie(COOKIE, key, secure=True, httponly=True, samesite="strict", max_age=43200)
    return {"user": user}
