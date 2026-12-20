"""GitHub App user grants. Never run Git or access a developer's credentials."""

import time
import re
from dataclasses import dataclass, field
from urllib.parse import urlsplit, quote

import httpx
from fastapi import Response
from pydantic import BaseModel, Field, SecretStr
from .auth import Problem
from .github_grants import Grants

API = "https://api.github.com"
MAX_ARCHIVE = 256 * 1024 * 1024


class Repository(BaseModel):
    repo: str = Field(max_length=190)
    ref: str = Field(default="", max_length=255)
    authenticated: bool = False
    includeCommits: bool = False

    def name(self):
        name = self.repo.strip().removeprefix("https://github.com/").rstrip("/").removesuffix(".git")
        if not re.fullmatch(r"[a-zA-Z0-9-]{1,39}/[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,99}", name):
            raise Problem("Вкажіть репозиторій GitHub у форматі owner/repo.")
        return name


# The public identifier is safe to distribute. A client secret must never ship in And.
DESKTOP_SLUG = "and-karaiuz"
DESKTOP_CLIENT_ID = "Iv23liCCXtXYVjRxXUXu"
TOKEN_URL = "https://github.com/login/oauth/access_token"


@dataclass
class Device:
    code: SecretStr = field(repr=False)
    expires: float
    interval: int
    next_poll: float
    polling: bool = False


def clear(session):
    session.github_generation += 1
    session.github_grants = Grants()
    session.github_installation = None
    session.github_device = None
    session.github_key = None
    session.github_login = ""
    session.github_error = ""
    session.github_expires = 0
    if session.attempt.get("provider") == "github":
        session.attempt = {}


async def begin_device(session):
    clear(session)
    generation = session.github_generation
    async with httpx.AsyncClient(timeout=15) as client:
        response = await client.post(
            "https://github.com/login/device/code",
            headers={"Accept": "application/json"},
            data={"client_id": DESKTOP_CLIENT_ID},
        )
    data = response.json()
    if data.get("error") == "device_flow_disabled":
        raise Problem("Власник GitHub App має ввімкнути Enable Device Flow у General і зберегти зміни.")
    if generation != session.github_generation or not response.is_success or not data.get("device_code"):
        raise Problem("Не вдалося розпочати вхід у GitHub. Спробуйте ще раз.")
    interval = max(5, int(data.get("interval", 5)))
    now = time.monotonic()
    session.github_device = Device(
        SecretStr(data["device_code"]), now + int(data["expires_in"]), interval, now + interval
    )
    return {"url": "https://github.com/login/device", "userCode": data["user_code"], "interval": interval}


async def accept(session, generation, client, data, verify=None):
    if not data.get("access_token"):
        raise Problem("GitHub не підтвердив вхід. Спробуйте ще раз.")
    key = SecretStr(data["access_token"])
    result = await client.get(API + "/user", headers=headers(key))
    check(result.status_code)
    if verify:
        await verify(key)
    if session.github_generation != generation:
        raise Problem("Підключення GitHub скасовано.")
    session.github_login = result.json()["login"]
    session.github_key = session.github_grants.seal(key.get_secret_value())
    session.github_expires = time.time() + int(data.get("expires_in") or 43200)
    session.github_device = None


async def poll_device(session):
    device = session.github_device
    if not device or time.monotonic() >= device.expires:
        session.github_device = None
        raise Problem("Час входу минув. Повторіть підключення GitHub.")
    if device.polling or time.monotonic() < device.next_poll:
        return {"interval": device.interval}
    generation = session.github_generation
    device.polling = True
    try:
        async with httpx.AsyncClient(timeout=20) as client:
            reply = await client.post(
                TOKEN_URL,
                headers={"Accept": "application/json"},
                data={
                    "client_id": DESKTOP_CLIENT_ID,
                    "device_code": device.code.get_secret_value(),
                    "grant_type": "urn:ietf:params:oauth:grant-type:device_code",
                },
            )
            data = reply.json()
            if session.github_device is not device:
                raise Problem("Вхід скасовано.")
            if data.get("error") in ("authorization_pending", "slow_down"):
                if data["error"] == "slow_down":
                    device.interval = max(device.interval + 5, int(data.get("interval", 0)))
                return {"interval": device.interval}
            session.github_device = None
            if not reply.is_success or data.get("error"):
                raise Problem("GitHub не підтвердив вхід. Запустіть підключення повторно.")
            await accept(session, generation, client, data)
            return {"connected": True}
    finally:
        device.next_poll = time.monotonic() + device.interval
        device.polling = False


def headers(key=None):
    result = {"Accept": "application/vnd.github+json", "User-Agent": "And/1.2"}
    if key:
        result["Authorization"] = "Bearer " + key.get_secret_value()
    return result


class Expired(Problem):
    pass


class RepositoryDenied(Problem):
    pass


def check(status):
    if status == 401:
        raise Expired("Вхід у GitHub завершився. Увійдіть повторно.")
    if status in (403, 429):
        raise Problem("GitHub обмежив доступ. Перевірте дозволи організації або повторіть пізніше.")
    if status != 200:
        raise Problem(f"GitHub ({status}). Перевірте доступ до репозиторію та гілки.")


async def _pages(client, key, path, field=None, *, optional=False, **params):
    page = 1
    while True:
        response = await client.get(
            API + path, headers=headers(key), params={**params, "per_page": 100, "page": page}
        )
        if (
            optional
            and response.status_code in (403, 404)
            and response.headers.get("x-ratelimit-remaining") != "0"
        ):
            return
        check(response.status_code)
        data = response.json()
        for item in data[field] if field else data:
            yield item
        if "next" not in response.links:
            break
        page += 1


def _summary(repo):
    return dict(name=repo["full_name"], private=repo["private"], branch=repo["default_branch"])


async def desktop_repositories(key):
    """Both sources are limited by the same GitHub App user grant."""
    found = {}

    def add(repo):
        if repo.get("permissions", {}).get("pull") is not False:
            found[repo["full_name"].casefold()] = _summary(repo)

    async with httpx.AsyncClient(timeout=30) as client:
        async for repo in _pages(
            client,
            key,
            "/user/repos",
            optional=True,
            affiliation="owner,collaborator,organization_member",
            visibility="all",
        ):
            add(repo)
        async for install in _pages(client, key, "/user/installations", "installations"):
            if install.get("app_slug") != DESKTOP_SLUG or install.get("suspended_at"):
                continue
            path = f"/user/installations/{int(install['id'])}/repositories"
            async for repo in _pages(client, key, path, "repositories", optional=True):
                add(repo)
    return sorted(found.values(), key=lambda row: row["name"].casefold())


async def desktop_repository(key, repo):
    """Check the exact repository with the user's grant, even after an access change."""
    name = repo.name()
    owner, project = name.split("/")
    async with httpx.AsyncClient(timeout=20) as client:
        response = await client.get(f"{API}/repos/{name}", headers=headers(key))
        if response.status_code == 404:
            detail = f"GitHub не показує доступної установки And для {owner}."
            async for app in _pages(client, key, "/user/installations", "installations"):
                if app.get("app_slug") != DESKTOP_SLUG:
                    continue
                if (app.get("account") or {}).get("login", "").casefold() == owner.casefold():
                    detail = (
                        f"Для {owner} дію And призупинено."
                        if app.get("suspended_at")
                        else f"And встановлено для {owner}, але доступ до {project} не підтверджено."
                    )
                    break
            raise RepositoryDenied(
                f"{detail} Перевірте посилання й акаунт. Для приватного проєкту попросіть "
                f"власника {owner} надати And Karaiuz доступ до {project} через Only select repositories."
            )
        if response.status_code in (301, 302, 307, 308):
            raise Problem("Репозиторій переміщено. Скопіюйте його актуальну адресу на GitHub.")
        check(response.status_code)
        result = response.json()
        if (
            result["full_name"].casefold() != name.casefold()
            or result.get("permissions", {}).get("pull") is False
        ):
            raise RepositoryDenied("GitHub не підтвердив право читати цей репозиторій.")
        return _summary(result)


async def catalog(key, repo: Repository):
    items = []
    async with httpx.AsyncClient(timeout=35) as client:
        for page in range(1, 10001):
            result = await client.get(
                f"{API}/repos/{repo.name()}/branches",
                headers=headers(key),
                params={"per_page": 100, "page": page},
            )
            check(result.status_code)
            for item in result.json():
                items.append(
                    dict(name=item["name"], sha=item["commit"]["sha"])
                    if repo.includeCommits
                    else item["name"]
                )
            if "next" not in result.links:
                break
    return items


async def history(key, repo: Repository):
    async with httpx.AsyncClient(timeout=20) as client:
        result = await client.get(
            f"{API}/repos/{repo.name()}/commits",
            headers=headers(key),
            params={"per_page": 10, **({"sha": repo.ref} if repo.ref else {})},
        )
        check(result.status_code)
        return [
            dict(sha=item["sha"][:12], subject=item["commit"]["message"].split("\n", 1)[0][:180])
            for item in result.json()
        ]


async def archive(data: Repository, key=None):
    name = data.name()
    if data.authenticated and not key:
        raise Problem("Повторіть вхід у GitHub перед оновленням проєкту.")
    if ".." in data.ref or data.ref == ".":
        raise Problem("Некоректна гілка.")
    url = f"{API}/repos/{name}/zipball"
    if data.ref:
        url += "/" + quote(data.ref, safe="")
    async with httpx.AsyncClient(timeout=90, follow_redirects=False) as http:
        first = await http.get(url, headers=headers(key if data.authenticated else None))
        if first.status_code not in (302, 307):
            check(first.status_code)
            raise Problem("GitHub не повернув посилання на архів.")
        target = first.headers["location"]
        parts = urlsplit(target)
        if parts.scheme != "https" or parts.netloc != "codeload.github.com":
            raise Problem("Невідома адреса завантаження.")
        blob = bytearray()
        async with http.stream("GET", target) as result:
            check(result.status_code)
            async for chunk in result.aiter_bytes():
                if len(blob) + len(chunk) > MAX_ARCHIVE:
                    raise Problem("Архів перевищує 256 МіБ. Виберіть локальну папку.")
                blob.extend(chunk)
        return Response(bytes(blob), media_type="application/zip")
