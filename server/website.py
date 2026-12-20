"""Short-lived OAuth grants for the web app. Never use a desktop registration here."""

import base64
import hashlib
import json
import os
import secrets
import time
from urllib.parse import urlencode

import httpx
from . import github, auth

enabled = os.getenv("CM_PUBLIC") == "1"
gh = json.loads(os.getenv("AND_GITHUB_APP") or "{}")
signing_key = os.getenv("AND_GITHUB_PRIVATE_KEY", "").strip()
oa = json.loads(os.getenv("AND_OPENAI_APP") or "{}")
COOKIE = "__Host-and-web"


class Account:
    """One web grant, shared only with its confirmed return tab in the same browser."""

    def __init__(self):
        self.profile = {}
        self.registration = auth.WebClient.parse(oa)

    def read(self, client):
        return self.profile if client and self.profile.get("client_id") == client else {}

    def save(self, profile):
        self.profile = profile

    def choices(self):
        if self.profile.get("access_token") or self.profile.get("identity_only"):
            yield dict(
                id=self.profile["client_id"],
                label=self.profile["label"],
                ready=bool(self.profile.get("access_token")),
                plan=self.profile.get("plan"),
            )


def web_client(origin):
    registration = auth.WebClient.parse(oa)
    if not registration:
        return None
    callback = oa.get("redirect_uri") or (os.getenv("CM_ORIGIN") or origin).rstrip("/") + "/auth/callback"
    if callback != origin + "/auth/callback":
        return None
    return registration


def begin_install(s, origin):
    if not all(gh.get(k) for k in ("slug", "client_id", "client_secret")):
        raise auth.Problem("Власник сайту ще налаштовує GitHub.")
    if s.github_key:
        raise auth.Problem("GitHub уже підключено.")
    github.clear(s)
    state = secrets.token_urlsafe(48)
    s.attempt = dict(
        provider="github",
        stage="install",
        state=state,
        redirect=origin + "/auth/github/installed",
        expires=time.time() + 600,
    )
    return {
        "url": "https://github.com/apps/"
        + github_slug()
        + "/installations/new?"
        + urlencode({"state": state})
    }


def begin(s, provider, origin, installation=None):
    is_github = provider == "github"
    if is_github and not all(gh.get(k) for k in ("slug", "client_id", "client_secret")):
        raise auth.Problem("Підключення GitHub ще не налаштовано. Виберіть папку.")
    registered = None if is_github else web_client(origin)
    if not is_github and not registered:
        raise auth.Problem("Вхід через ChatGPT для цієї адреси ще не налаштовано.")
    if is_github:
        if s.github_key:
            raise auth.Problem("GitHub уже підключено.")
        github.clear(s)
    state, nonce, verifier = (secrets.token_urlsafe(48) for _ in range(3))
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    redirect = origin + ("/auth/github" if is_github else "/auth/callback")
    client = gh["client_id"] if is_github else registered.client_id
    s.attempt = dict(
        provider=provider,
        generation=s.github_generation if is_github else None,
        installation=installation,
        client=client,
        state=state,
        nonce=nonce,
        verifier=verifier,
        redirect=redirect,
        expires=time.time() + 600,
    )
    s.outcome = ""
    params = dict(
        client_id=client,
        redirect_uri=redirect,
        state=state,
        code_challenge=challenge,
        code_challenge_method="S256",
    )
    if is_github:
        return {"url": "https://github.com/login/oauth/authorize?" + urlencode(params)}
    params.update(
        scope=auth.SCOPE if registered.plan else auth.IDENTITY, response_type="code", nonce=nonce
    )
    if registered.plan:
        params["resource"] = auth.RESOURCE
    return {"url": auth.ACCOUNTS + "/authorize?" + urlencode(params)}


async def finish_github(s, attempt, query):
    if query.get("error") or not query.get("code") or time.time() > attempt["expires"]:
        raise auth.Problem("Вхід у GitHub скасовано або час очікування минув.")
    selected = attempt.get("installation")

    async def verify(key):
        # The installation ID in the return URL is not proof of membership.
        if not await repositories(key, selected):
            raise auth.Problem(
                "GitHub не підтвердив доступ до цієї установки. Перевірте акаунт і вибрані репозиторії."
            )

    async with httpx.AsyncClient(timeout=25) as client:
        reply = await client.post(
            github.TOKEN_URL,
            headers={"Accept": "application/json"},
            data={
                "client_id": gh["client_id"],
                "client_secret": gh["client_secret"],
                "code": query["code"],
                "code_verifier": attempt["verifier"],
                "redirect_uri": attempt["redirect"],
            },
        )
        data = reply.raise_for_status().json()
        await github.accept(s, attempt["generation"], client, data, verify if selected else None)
        s.github_installation = selected
    if selected:
        return False
    # First-time users must also install the app on the chosen repositories.
    # An API outage here must not turn a completed grant into a failed login.
    try:
        return not await repositories(s.github_grants.open(s.github_key))
    except (httpx.HTTPError, auth.Problem):
        return False


async def revoke(key):
    if not key or not enabled:
        return False
    try:
        async with httpx.AsyncClient(timeout=10) as client:
            result = await client.request(
                "DELETE",
                f"{github.API}/applications/{gh['client_id']}/token",
                auth=(gh["client_id"], gh["client_secret"]),
                json={"access_token": key.get_secret_value()},
            )
        return result.status_code == 204
    except httpx.HTTPError:
        return False


def github_slug():
    return gh.get("slug", "") if enabled else github.DESKTOP_SLUG


async def repositories(key, selected=None):
    if not key:
        raise auth.Problem("Увійдіть через GitHub.")
    async with httpx.AsyncClient(timeout=30) as client:

        async def pages(path, field):
            page = 1
            while True:
                result = await client.get(
                    github.API + path, headers=github.headers(key), params={"per_page": 100, "page": page}
                )
                github.check(result.status_code)
                for record in result.json()[field]:
                    yield record
                if "next" not in result.links:
                    return
                page += 1

        found = {}
        async for install in pages("/user/installations", "installations"):
            if install.get("app_slug") != github_slug() or install.get("suspended_at"):
                continue
            identifier = int(install["id"])
            if selected is not None and selected != identifier:
                continue
            async for repo in pages(f"/user/installations/{identifier}/repositories", "repositories"):
                if repo.get("permissions", {}).get("pull") is False:
                    continue
                name = repo["full_name"]
                found[name] = dict(
                    name=name,
                    private=repo["private"],
                    branch=repo["default_branch"],
                    installation=identifier,
                    repository=repo.get("id"),
                )
        return sorted(found.values(), key=lambda row: row["name"].lower())
