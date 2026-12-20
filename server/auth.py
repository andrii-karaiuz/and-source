"""Sign in with ChatGPT. Tokens never cross the browser API."""

import asyncio
import base64
import ctypes
from dataclasses import dataclass, field
import hashlib
import json
import os
from pathlib import Path
import secrets
import sqlite3
import time
import uuid
from urllib.parse import quote_plus, urlencode

import httpx
import jwt

ISSUER = "https://auth.openai.com"
ACCOUNTS = ISSUER + "/api/accounts"
RESOURCE = "https://api.openai.com/v1"
DYNAMIC = "dynamic_agent_client"
PLAN = "chatgpt.tokens.use.direct"
IDENTITY = "openid profile email"
SCOPE = f"{IDENTITY} offline_access resource.invoke {PLAN}"
lock = asyncio.Lock()


class Problem(Exception):
    """Safe to display to the user."""


@dataclass(frozen=True)
class WebClient:
    client_id: str
    plan: bool
    method: str
    secret: str = field(repr=False)

    @classmethod
    def parse(cls, cfg):
        if not isinstance(cfg, dict):
            return None
        ident = cfg.get("client_id")
        secret = cfg.get("client_secret", "")
        method = cfg.get("token_endpoint_auth_method", "client_secret_basic" if secret else "none")
        if (
            not isinstance(ident, str)
            or not ident
            or ident in (DYNAMIC, "host", "oaiapp_example")
            or ident.startswith(("sk-", "ghp_", "github_pat_", "eyJ"))
            or not ident.isascii()
            or not ident.isprintable()
            or any(c.isspace() for c in ident)
            or not isinstance(cfg.get("plan_approved"), bool)
            or not isinstance(secret, str)
            or secret.strip() != secret
            or method not in ("none", "client_secret_basic", "client_secret_post")
            or (method == "none") != (not secret)
        ):
            return None
        return cls(ident, cfg["plan_approved"], method, secret)

    def authenticate(self, values):
        if values.get("client_id") != self.client_id:
            raise Problem("Невірний ідентифікатор вебзастосунку.")
        if self.method == "client_secret_basic":
            value = f"{quote_plus(self.client_id)}:{quote_plus(self.secret)}"
            return {"Authorization": "Basic " + base64.b64encode(value.encode("ascii")).decode("ascii")}
        if self.method == "client_secret_post":
            values["client_secret"] = self.secret
        return {}


class Blob(ctypes.Structure):
    _fields_ = [("size", ctypes.c_ulong), ("data", ctypes.c_void_p)]


def protect(data, decrypt=False):
    if os.name != "nt":
        return data  # private directory and 0600 database
    crypto = ctypes.windll.crypt32
    func = crypto.CryptUnprotectData if decrypt else crypto.CryptProtectData
    src = Blob(len(data), ctypes.cast(ctypes.c_char_p(data), ctypes.c_void_p))
    dst = Blob()
    if not func(ctypes.byref(src), None, None, None, None, 1, ctypes.byref(dst)):
        raise Problem("Не вдалося відкрити сховище Windows.")
    try:
        return ctypes.string_at(dst.data, dst.size)
    finally:
        ctypes.windll.kernel32.LocalFree(ctypes.c_void_p(dst.data))


class Vault:
    registration = None

    def __init__(self, path=None):
        root = path or Path(os.getenv("LOCALAPPDATA") or Path.home() / ".config") / "AndSource"
        root.mkdir(mode=0o700, parents=True, exist_ok=True)
        db = root / "accounts.sqlite"
        db.touch(mode=0o600, exist_ok=True)
        self.conn = sqlite3.connect(db, check_same_thread=False)
        with self.conn:
            self.conn.execute("CREATE TABLE IF NOT EXISTS profiles (id TEXT PRIMARY KEY, data BLOB)")
            self.conn.execute("INSERT OR IGNORE INTO profiles VALUES ('host', ?)", (uuid.uuid4().urn,))
        self.host = self.conn.execute("SELECT data FROM profiles WHERE id='host'").fetchone()[0]

    def save(self, profile):
        with self.conn:
            self.conn.execute(
                "INSERT OR REPLACE INTO profiles VALUES (?, ?)",
                (profile["client_id"], protect(json.dumps(profile).encode())),
            )

    def read(self, client):
        row = self.conn.execute(
            "SELECT data FROM profiles WHERE id=? AND id!='host'", (client,)
        ).fetchone()
        return json.loads(protect(row[0], True)) if row else {}

    def choices(self):
        for (key,) in self.conn.execute("SELECT id FROM profiles WHERE id!='host'"):
            account = self.read(key)
            yield dict(
                id=key,
                label=account["label"],
                ready=bool(account.get("access_token")),
                plan=account.get("plan"),
            )


def begin(store, client, redirect):
    old = store.read(client)
    if client and not old:
        raise Problem("Невідома реєстрація.")
    state, nonce, verifier = (secrets.token_urlsafe(48) for _ in range(3))
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    params = dict(
        client_id=client or DYNAMIC,
        ext_agent_host_id=store.host,
        response_type="code",
        redirect_uri=redirect,
        scope=SCOPE,
        resource=RESOURCE,
        nonce=nonce,
        state=state,
        code_challenge_method="S256",
        code_challenge=challenge,
    )
    if not old:
        params["agent_name_hint"] = "And"
    attempt = dict(
        client=client,
        redirect=redirect,
        nonce=nonce,
        verifier=verifier,
        state=state,
        expires=time.time() + 600,
    )
    return attempt, ACCOUNTS + "/authorize?" + urlencode(params)


async def exchange(http, registration=None, **values):
    if not registration or registration.plan:
        values["resource"] = RESOURCE
    headers = registration.authenticate(values) if registration else {}
    reply = await http.post(ACCOUNTS + "/oauth/token", data=values, headers=headers)
    if reply.status_code != 200:
        raise Problem(
            f"Обмін коду або оновлення сесії не пройшли (HTTP {reply.status_code}). Увійдіть знову."
        )
    data = reply.json()
    if data.get("client_id", values["client_id"]) != values["client_id"]:
        raise Problem("OpenAI повернув інший ідентифікатор клієнта.")
    return data


def verify(token, keys, client, nonce):
    key_id = jwt.get_unverified_header(token)["kid"]
    key = next(k for k in jwt.PyJWKSet.from_dict(keys).keys if k.key_id == key_id)
    claims = jwt.decode(
        token,
        key.key,
        algorithms=["RS256"],
        audience=client,
        issuer=ISSUER,
        options={"require": ["exp", "sub", "iss", "aud", "nonce"]},
    )
    if claims["nonce"] != nonce:
        raise Problem("Недійсний nonce.")
    if (
        not claims["sub"]
        or claims.get("azp", client) != client
        or (isinstance(claims["aud"], list) and len(claims["aud"]) > 1 and "azp" not in claims)
    ):
        raise Problem("OpenAI не підтвердив обліковий запис для цього застосунку.")
    return claims


def credentials(profile, data):
    scopes = data["scope"].split() if "scope" in data else profile.get("scopes", [])
    if PLAN not in scopes or "resource.invoke" not in scopes or not data.get("access_token"):
        raise Problem("Доступ до лімітів ChatGPT не надано.")
    return dict(
        profile,
        access_token=data["access_token"],
        scopes=scopes,
        expires=time.time() + int(data["expires_in"]),
        refresh_token=data.get("refresh_token") or profile.get("refresh_token"),
    )


async def finish(store, attempt, params):
    if (
        not attempt
        or time.time() > attempt["expires"]
        or params.get("state") != attempt["state"]
        or params.get("iss", ISSUER) != ISSUER
        or params.get("error")
        or not params.get("code")
    ):
        raise Problem("Вхід скасовано або запит застарів.")
    client = params.get("client_id", attempt["client"])
    if not client or client in (DYNAMIC, "host") or (attempt["client"] and attempt["client"] != client):
        raise Problem("Невірний ідентифікатор застосунку.")
    registration = store.registration
    if attempt.get("provider") == "openai" and not registration:
        raise Problem("Вебклієнт OpenAI не налаштовано.")
    async with httpx.AsyncClient(timeout=20) as http:
        data = await exchange(
            http,
            registration,
            grant_type="authorization_code",
            client_id=client,
            code=params["code"],
            code_verifier=attempt["verifier"],
            redirect_uri=attempt["redirect"],
        )
        jwks = await http.get(ISSUER + "/.well-known/jwks.json")
        user = verify(data["id_token"], jwks.raise_for_status().json(), client, attempt["nonce"])
    old = store.read(client)
    if old and old["sub"] != user["sub"]:
        raise Problem("Виберіть початковий обліковий запис.")
    profile = dict(
        client_id=client,
        sub=user["sub"],
        label=(user.get("name") or user.get("email") or "ChatGPT")
        + ("" if registration else f" · {client[-6:]}"),
        plan=(
            user.get("https://api.openai.com/auth", {}).get("chatgpt_plan_type")
            if isinstance(user.get("https://api.openai.com/auth"), dict)
            else None
        ),
    )
    if registration and not registration.plan:
        # An identity grant never authorizes a model request, even if a token is present.
        store.save(dict(profile, identity_only=True))
    else:
        if not registration:
            profile["id_token"] = data["id_token"]
        store.save(credentials(profile, data))
    return client


async def access(store, client):
    async with lock:
        profile = store.read(client)
        if profile.get("identity_only"):
            raise Problem("Вхід підтверджено, але цей вебклієнт не має доступу до моделей за підпискою.")
        if not profile.get("access_token"):
            raise Problem("Увійдіть у ChatGPT у налаштуваннях.")
        if time.time() + 90 >= profile["expires"]:
            if not profile.get("refresh_token"):
                raise Problem("Потрібно повторно увійти.")
            async with httpx.AsyncClient(timeout=20) as http:
                data = await exchange(
                    http,
                    store.registration,
                    grant_type="refresh_token",
                    client_id=client,
                    refresh_token=profile["refresh_token"],
                )
            profile = credentials(profile, data)
            store.save(profile)
        return profile["access_token"]


async def logout(store, client):
    async with lock:
        profile = store.read(client)
        if not profile:
            return True
        store.save({k: profile[k] for k in ("client_id", "sub", "label")})
        if not profile.get("refresh_token"):
            return not profile.get("access_token")
        values = dict(token=profile["refresh_token"], token_type_hint="refresh_token", client_id=client)
        headers = store.registration.authenticate(values) if store.registration else {}
        async with httpx.AsyncClient(timeout=6) as http:
            for delay in (0, 1, 2):
                await asyncio.sleep(delay)
                try:
                    reply = await http.post(
                        ACCOUNTS + "/oauth/revoke",
                        data=values,
                        headers=headers,
                    )
                    if reply.status_code < 500:
                        return reply.status_code == 200
                except httpx.HTTPError:
                    continue
        return False
