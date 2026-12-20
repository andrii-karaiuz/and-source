import asyncio
from dataclasses import dataclass, field
from functools import lru_cache
import mimetypes
import os
from pathlib import Path
import secrets
import time
from urllib.parse import urlsplit

from fastapi import Body, FastAPI, HTTPException, Request, WebSocket
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, RedirectResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from starlette.middleware.trustedhost import TrustedHostMiddleware
from pydantic import BaseModel, Field

import httpx
from fastapi import Response
from . import answers, auth, speech, desktop, access, github, website, claude, voice

native = False

remote = os.getenv("CM_ORIGIN", "").rstrip("/")
if remote and (not remote.startswith("https://") or urlsplit(remote).path):
    raise RuntimeError("CM_ORIGIN must be the public HTTPS origin")
origins = {remote, os.getenv("CM_ALT_ORIGIN", "").rstrip("/")} - {""}
if any(not url.startswith("https://") or not urlsplit(url).hostname for url in origins):
    raise RuntimeError("Expected HTTPS origin")
if (os.getenv("CONTAINER_APP_NAME") or website.enabled) and (not remote or not website.enabled):
    raise RuntimeError("Azure Container Apps requires CM_ORIGIN and CM_PUBLIC")
if os.getenv("WEBSITE_SITE_NAME") and not remote:
    raise RuntimeError("Set CM_ORIGIN and enable Easy Auth before deploying")

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
app.add_middleware(
    TrustedHostMiddleware,
    allowed_hosts=[urlsplit(url).hostname for url in origins] if remote else ["127.0.0.1"],
)


RETURN_TTL = 300


@dataclass
class LoginReturn:
    origin: str
    selector: str = field(default_factory=lambda: secrets.token_hex(12))
    proof: str = field(default_factory=lambda: secrets.token_urlsafe(32), repr=False)
    expires: float = field(default_factory=lambda: time.time() + RETURN_TTL)

    @property
    def cookie(self):
        return "and-return-" + self.selector


@dataclass
class Session:
    user: str
    updated: float = field(default_factory=time.time)
    client: str = ""
    attempt: dict = field(default_factory=dict, repr=False)
    login_return: LoginReturn | None = None
    outcome: str = ""
    pairing: str = ""
    editor: dict = field(default_factory=dict)
    github_login: str = ""
    github_key: bytes | None = field(default=None, repr=False)
    github_grants: github.Grants = field(default_factory=github.Grants, repr=False)
    github_installation: int | None = None
    github_device: github.Device | None = field(default=None, repr=False)
    github_generation: int = 0
    github_connecting: int | None = None
    github_expires: float = 0
    github_error: str = ""
    web_account: website.Account = field(default_factory=website.Account, repr=False)
    claude_connection: claude.Connection | None = field(default=None, repr=False)
    catalog_revision: int = 0
    efforts: dict[str, list[str]] = field(default_factory=dict)

    def set_client(self, client):
        # Registered web logins can have the same client ID for different users.
        self.client = client
        self.login_return = None
        self.catalog_revision += 1
        self.efforts.clear()


sessions: dict[str, Session] = {}


@lru_cache
def vault():
    return None if remote else auth.Vault()


def store_for(s):
    return s.web_account if website.enabled else vault()


def principal(conn):
    if website.enabled:
        return conn.cookies.get(website.COOKIE, "")
    if remote and access.invites:
        return access.identify(conn)
    return conn.headers.get("x-ms-client-principal-id", "") if remote else "desktop"


def origin(conn):
    if remote:
        url = "https://" + conn.headers["host"]
        if url not in origins:
            return ""
        # App Service routes to the Container Apps host using its own TLS name.
        # A gateway may select only the configured canonical OAuth origin.
        if website.enabled and conn.headers.get("x-and-host") == urlsplit(remote).netloc:
            return remote
        return url
    return "http://" + conn.headers["host"]


def find(conn, token):
    session = sessions.get(token)
    if (
        not session
        or session.user != principal(conn)
        or time.time() - session.updated > 43200
        or conn.headers.get("origin") != origin(conn)
    ):
        raise HTTPException(403, "Сесію втрачено. Оновіть сторінку.")
    session.updated = time.time()
    return session


@app.middleware("http")
async def secure(request: Request, call_next):
    path = request.url.path
    if path == "/healthz":
        return JSONResponse(
            {"ready": True, **({"build": os.environ["AND_BUILD"][:10]} if os.getenv("AND_BUILD") else {})}
        )
    if website.enabled and path in ("/api/unlock", "/api/editor", "/api/pair"):
        return JSONResponse({}, 403)
    public = (website.enabled and (not path.startswith("/api/") or path == "/api/connect")) or (
        remote and access.invites and (not path.startswith("/api/") or path == "/api/unlock")
    )
    if not website.enabled and access.invites and path == "/api/connect" and not principal(request):
        return JSONResponse({"locked": True})
    if not principal(request) and not public:
        return JSONResponse({"detail": "Потрібна авторизація."}, 401)
    if int(request.headers.get("content-length") or 0) > 5_000_000:
        return JSONResponse({}, 413)
    if path.startswith("/api/") and path != "/api/editor":
        if request.headers.get("origin") != origin(request) or request.headers.get("x-cm") != "1":
            return JSONResponse({}, 403)
        if not path in ("/api/connect", "/api/unlock"):
            try:
                request.state.session = find(request, request.headers.get("x-session", ""))
            except HTTPException as e:
                return JSONResponse({"detail": e.detail}, e.status_code)
        if remote:
            try:
                if path == "/api/unlock":
                    access.limit("unlock", 30)
                else:
                    user = principal(request)
                    if website.enabled and path == "/api/connect":
                        access.limit("connect-all", 180)
                    if website.enabled and path == "/api/github":
                        access.limit("downloads-all", 24)
                    access.limit(("all", user), 180)
                    if path in ("/api/answer", "/api/github", "/api/connect", "/api/claude/models"):
                        access.limit((path, user), 6 if path == "/api/github" else 20)
            except HTTPException as e:
                return JSONResponse({"detail": e.detail}, e.status_code)
    response = await call_next(request)
    response.headers.update(
        {
            "Referrer-Policy": "no-referrer",
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; "
            "media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; connect-src 'self' "
            + (" ".join(u.replace("https:", "wss:") for u in origins) if remote else "ws://127.0.0.1:*"),
        }
    )
    return response


@app.exception_handler(RequestValidationError)
async def invalid(request, error):
    return JSONResponse({"detail": "Перевірте поля та розмір запиту."}, 422)


@app.exception_handler(auth.Problem)
async def problem(request, error):
    return JSONResponse({"detail": str(error)}, 400)


@app.exception_handler(httpx.HTTPError)
async def network_error(request, exc):
    return JSONResponse({"detail": "Не вдалося зв’язатися з провайдером. Перевірте мережу та TLS."}, 502)


class Invitation(BaseModel):
    code: str = Field(min_length=12, max_length=256)


@app.post("/api/unlock")
async def unlock(data: Invitation, response: Response):
    if not remote or not access.invites:
        raise HTTPException(403)
    return access.signin(data.code.strip(), response)


@app.post("/api/leave")
async def leave(request: Request, response: Response):
    access.logins.pop(request.cookies.get(access.COOKIE), None)
    response.delete_cookie(access.COOKIE, secure=True, httponly=True, samesite="strict")
    sessions.pop(request.headers.get("x-session"), None)
    return True


@app.post("/api/github/install")
async def github_install(request: Request):
    if not website.enabled:
        raise HTTPException(403)
    # GitHub supports a single Setup URL on the canonical web origin.
    if origin(request) != remote:
        return website.begin(request.state.session, "github", origin(request))
    return website.begin_install(request.state.session, origin(request))


@app.post("/api/github/login")
async def github_login(request: Request):
    if website.enabled:
        return website.begin(request.state.session, "github", origin(request))
    if remote:
        raise HTTPException(403)
    return await github.begin_device(request.state.session)


@app.post("/api/github/device")
async def github_device(request: Request):
    if remote:
        raise HTTPException(403)
    return await github.poll_device(request.state.session)


@app.post("/api/github/logout")
async def github_logout(request: Request):
    session = request.state.session
    grants = session.github_grants
    key = grants.open(session.github_key)
    github.clear(session)
    revoked = await asyncio.gather(website.revoke(key), grants.revoke())
    return {"revoked": all(revoked)}


@app.exception_handler(github.Expired)
async def github_expired(request, error):
    session = request.state.session
    if session.github_key is getattr(request.state, "github_key", None):
        github.clear(session)
        session.github_error = str(error)
    return JSONResponse({"detail": str(error)}, 400)


async def github_access(request, repo=None, *, resolve=False):
    session = request.state.session
    if session.github_expires and time.time() >= session.github_expires:
        github.clear(session)
    grants = session.github_grants
    request.state.github_key = session.github_key
    key = grants.open(session.github_key)
    if not remote:
        if not key:
            raise auth.Problem("Увійдіть через GitHub.")
        if not repo:
            result = await github.desktop_repositories(key)
        else:
            try:
                result = await github.desktop_repository(key, repo)
            except github.RepositoryDenied as exc:
                raise HTTPException(403, str(exc)) from None
        if session.github_grants is not grants:
            raise HTTPException(403)
        return result if not repo or resolve else key
    # A user token can also read unrelated public code. Enforce the app's
    # installation selection here, including for imports from saved projects.
    repos = await website.repositories(key, session.github_installation)
    if session.github_grants is not grants:
        raise HTTPException(403)
    if not repo:
        return [{k: r[k] for k in ("name", "branch", "private")} for r in repos]
    name = repo.name().casefold()
    selected = next((r for r in repos if r["name"].casefold() == name), None)
    if not selected:
        raise HTTPException(403, "Надайте And доступ до цього репозиторію на GitHub.")
    if website.enabled and website.signing_key:
        key = await grants.for_repository(
            website.gh["client_id"], selected["installation"], selected["repository"], website.signing_key
        )
        if session.github_grants is not grants:
            await grants.revoke()
            raise HTTPException(403)
    return key


@app.post("/api/github/repos")
async def github_repos(request: Request):
    return await github_access(request)


@app.post("/api/github/resolve")
async def github_resolve(request: Request, data: github.Repository):
    if remote:
        raise HTTPException(404)
    return await github_access(request, data, resolve=True)


@app.post("/api/github/branches")
async def github_branches(request: Request, data: github.Repository):
    return await github.catalog(await github_access(request, data), data)


@app.post("/api/github/history")
async def github_history(request: Request, data: github.Repository):
    return await github.history(await github_access(request, data), data)


@app.post("/api/github")
async def import_project(request: Request, data: github.Repository):
    if website.enabled and (not data.authenticated or not request.state.session.github_key):
        raise HTTPException(403)
    key = await github_access(request, data) if data.authenticated else None
    return await github.archive(data, key)


def resume_login(request: Request, response: Response, tab: Session, selector: str):
    # The link only identifies the confirmation. Its one-use proof stays in
    # an HttpOnly cookie, and only the ChatGPT connection follows the user.
    for source in sessions.values():
        link = source.login_return
        if not link or link.selector != selector:
            continue
        proof = request.cookies.get(link.cookie, "")
        if (
            source.user == tab.user
            and source.client
            and link.origin == origin(request)
            and time.time() < link.expires
            and secrets.compare_digest(proof.encode(), link.proof.encode())
        ):
            source.login_return = None
            response.delete_cookie(link.cookie, path="/api/connect", secure=bool(remote), httponly=True)
            if website.enabled:
                tab.web_account = source.web_account
            tab.set_client(source.client)
            return
        break
    tab.outcome = "Посилання для входу вже не діє. Поверніться до першої вкладки або увійдіть знову."


@app.post("/api/connect")
async def connect(
    request: Request, response: Response, return_id: str = Body("", embed=True, pattern=r"^[0-9a-f]{24}$")
):
    for token, s in list(sessions.items()):
        if time.time() - s.updated > 43200:
            del sessions[token]
        elif s.login_return and time.time() >= s.login_return.expires:
            s.login_return = None
    token = secrets.token_urlsafe(32)
    browser = principal(request)
    if website.enabled:
        if len(sessions) >= 3000:
            raise HTTPException(429)
        if not browser:
            browser = secrets.token_urlsafe(32)
            response.set_cookie(
                website.COOKIE, browser, secure=True, httponly=True, samesite="lax", max_age=43200
            )
    tab = Session(browser)
    if return_id:
        resume_login(request, response, tab, return_id)
    sessions[token] = tab
    registration = website.web_client(origin(request)) if website.enabled else None
    return dict(
        token=token,
        remote=bool(remote),
        native=native and not remote,
        voiceAvailable=not remote and voice.available(),
        user=principal(request) if remote and access.invites and not website.enabled else "",
        chatgptLogin=not remote or bool(registration),
        planEnabled=not remote or bool(registration and registration.plan),
        githubApp=website.github_slug() if website.enabled or not remote else "",
        hardware=await asyncio.to_thread(speech.hardware),
    )


@app.post("/api/status")
async def status(request: Request):
    s = request.state.session
    if s.attempt and time.time() > s.attempt["expires"]:
        if s.attempt.get("provider") == "github":
            s.github_error = "Час підключення GitHub минув. Повторіть вхід."
        else:
            s.outcome = "Час очікування входу минув. Повторіть підключення."
        s.attempt = {}
    if s.github_expires and time.time() >= s.github_expires:
        github.clear(s)
        s.github_error = "Вхід у GitHub завершився. Увійдіть повторно."
    connecting = s.github_connecting == s.github_generation
    outcome, s.outcome = s.outcome, ""
    return dict(
        accounts=list(store_for(s).choices()) if store_for(s) else [],
        github=s.github_login,
        githubError=s.github_error,
        githubInstalling=s.attempt.get("stage") == "install",
        client=s.client,
        catalogRevision=s.catalog_revision,
        outcome=outcome,
        waiting=bool(s.attempt) or connecting,
        waitingFor="github" if connecting else s.attempt.get("provider", ""),
        editor=s.editor,
        pairing=s.pairing,
    )


@app.post("/api/pair")
async def pair(request: Request):
    if remote:
        raise HTTPException(403)
    s = request.state.session
    s.pairing = "" if s.pairing else secrets.token_urlsafe(24)
    s.editor = {}
    return s.pairing


class Selection(BaseModel):
    blocked: bool = False
    project: str = Field(max_length=256)
    path: str = Field(max_length=1024)
    start: int = Field(ge=1)
    end: int = Field(ge=1)


@app.post("/api/selection")
async def current_selection(request: Request):
    return request.state.session.editor


@app.post("/api/editor")
async def editor(request: Request, selection: Selection):
    if remote or request.headers.get("origin"):
        raise HTTPException(403)
    key = request.headers.get("x-pair", "")
    for s in sessions.values():
        if s.pairing and secrets.compare_digest(key, s.pairing) and time.time() - s.updated < 43200:
            s.editor = (
                {"blocked": True} if selection.blocked else selection.model_dump(exclude={"blocked"})
            )
            return True
    raise HTTPException(403)


@app.post("/api/login")
async def login(request: Request, client: str = ""):
    if website.enabled:
        return website.begin(request.state.session, "openai", origin(request))
    if remote:
        raise HTTPException(403)
    s = request.state.session
    s.attempt, url = auth.begin(vault(), client, origin(request) + "/auth/callback")
    s.outcome = ""
    if native:
        opened = await asyncio.to_thread(desktop.authorize, url)
        if not opened:
            s.attempt = {}
            raise auth.Problem("Не вдалося відкрити браузер. Перевірте браузер за замовчуванням.")
        return {"opened": True}
    return {"url": url}


@app.get("/auth/github/installed")
async def installation_return(request: Request, state: str = ""):
    if not website.enabled:
        raise HTTPException(404)
    query = request.query_params
    if any(
        len(query.getlist(k)) > 1 for k in ("state", "installation_id", "setup_action", "code", "error")
    ):
        raise HTTPException(400)
    if not state:
        # An installation update without state may refresh the original tab.
        # Never accept a grant, installation ID or account from such a return.
        return RedirectResponse("/signed-in.html?installed", 303)
    s = next((s for s in sessions.values() if s.attempt.get("state") == state), None)
    if (
        not s
        or s.attempt.get("stage") != "install"
        or s.user != principal(request)
        or s.attempt["redirect"] != origin(request) + request.url.path
        or time.time() >= s.attempt["expires"]
        or time.time() - s.updated > 43200
    ):
        raise HTTPException(400)
    s.attempt = {}
    identifier = query.get("installation_id", "")
    if query.get("setup_action") == "request":
        s.github_error = (
            "Потрібне схвалення адміністратора організації. Після нього повторіть підключення."
        )
    elif (
        "error" in query
        or "code" in query
        or query.get("setup_action") not in ("install", "update")
        or not identifier.isascii()
        or not identifier.isdecimal()
        or len(identifier) > 19
        or int(identifier) < 1
    ):
        s.github_error = "GitHub не підтвердив встановлення. Повторіть підключення."
    else:
        # Rotate state and bind the OAuth exchange to the same browser and installation.
        auth_url = website.begin(s, "github", origin(request), int(identifier))
        return RedirectResponse(auth_url["url"], 303)
    return RedirectResponse("/signed-in.html?error", 303)


@app.get("/auth/github")
@app.get("/auth/callback")
async def callback(request: Request, state: str = ""):
    if any(
        len(request.query_params.getlist(k)) > 1 for k in ("state", "code", "iss", "client_id", "error")
    ):
        raise HTTPException(400)
    s = next((s for s in sessions.values() if s.attempt.get("state") == state), None)
    if not state or not s or (remote and not website.enabled):
        raise HTTPException(400)
    if s.attempt["redirect"] != origin(request) + request.url.path:
        raise HTTPException(400)
    provider = "github" if request.url.path == "/auth/github" else "openai"
    if website.enabled:
        if (
            s.user != principal(request)
            or time.time() - s.updated > 43200
            or s.attempt.get("provider") != provider
        ):
            raise HTTPException(400)
    elif provider != "openai":
        raise HTTPException(400)
    attempt, s.attempt = s.attempt, {}
    if provider == "github":
        generation = s.github_connecting = s.github_generation
        try:
            install = await website.finish_github(s, attempt, request.query_params)
            if generation == s.github_generation and s.github_key:
                if install:
                    return RedirectResponse(
                        "https://github.com/apps/" + website.github_slug() + "/installations/new", 303
                    )
                return RedirectResponse("/signed-in.html?ok", 303)
        except auth.Problem as exc:
            if generation == s.github_generation:
                s.github_error = str(exc)
        except (httpx.HTTPError, ValueError, KeyError):
            if generation == s.github_generation:
                s.github_error = "Не вдалося підтвердити вхід через GitHub. Спробуйте ще раз."
        finally:
            if s.github_connecting == generation:
                s.github_connecting = None
        return RedirectResponse("/signed-in.html?error", 303)
    try:
        if website.enabled:
            account = s.web_account
            client = await auth.finish(account, attempt, request.query_params)
            if account is not s.web_account:
                return RedirectResponse("/signed-in.html?error", 303)
            s.set_client(client)
        else:
            s.set_client(await auth.finish(store_for(s), attempt, request.query_params))
        s.outcome = "ok"
    except auth.Problem as exc:
        s.outcome = str(exc)
    except httpx.HTTPError:
        s.outcome = "Не вдалося з’єднатися з auth.openai.com для обміну коду або отримання JWKS."
    except Exception:
        s.outcome = "Не вдалося підтвердити підпис або дані облікового запису. Перевірте годинник і повторіть вхід."
    if s.outcome != "ok":
        return RedirectResponse("/signed-in.html?error", 303)
    link = s.login_return = LoginReturn(origin(request))
    response = RedirectResponse("/signed-in.html?ok#and-return=" + link.selector, 303)
    response.set_cookie(
        link.cookie,
        link.proof,
        max_age=RETURN_TTL,
        path="/api/connect",
        secure=bool(remote),
        httponly=True,
        samesite="strict",
    )
    return response


@app.post("/api/account")
async def account(request: Request, client: str):
    if remote:
        raise HTTPException(403)
    s = request.state.session
    await auth.access(vault(), client)
    s.set_client(client)
    return True


@app.post("/api/logout")
async def logout(request: Request):
    if website.enabled:
        session = request.state.session
        old, client = session.web_account, session.client
        for tab in sessions.values():
            if tab.web_account is old:
                tab.set_client("")
                tab.web_account = website.Account()
                tab.attempt = {}
                tab.outcome = ""
        return await auth.logout(old, client) if client else True
    if remote:
        raise HTTPException(403)
    client = request.state.session.client
    if not client:
        raise HTTPException(400)
    for s in sessions.values():
        if s.client == client:
            s.set_client("")
    return await auth.logout(vault(), client)


@app.post("/api/models")
async def models(request: Request):
    if remote and not website.enabled:
        raise HTTPException(403)
    try:
        s = request.state.session
        revision = s.catalog_revision
        catalog = await answers.models(store_for(s), s.client)
        if s.catalog_revision != revision:
            raise auth.Problem("Акаунт ChatGPT змінився. Оновіть список моделей.")
        s.efforts = {m["id"]: m["efforts"] for m in catalog if m.get("efforts")}
        return catalog
    except auth.Problem:
        raise
    except Exception:
        raise auth.Problem("Не вдалося отримати список моделей.")


@app.post("/api/claude/models")
async def connect_claude(request: Request, credentials: claude.Credentials):
    session = request.state.session
    connection, catalog = await claude.connect(credentials.key)
    session.claude_connection = connection
    return catalog


@app.post("/api/claude/logout")
async def disconnect_claude(request: Request):
    request.state.session.claude_connection = None
    return True


@app.post("/api/answer")
async def answer(request: Request, query: answers.Query):
    s = request.state.session
    if query.provider == "claude":
        if not s.claude_connection:
            raise auth.Problem("Спочатку підключіть Claude.")
        s.claude_connection.verify(query.key, query.model)
    elif website.enabled and (query.provider != "plan" or not s.client):
        raise auth.Problem("Спочатку підключіть ChatGPT.")
    elif website.enabled and not s.web_account.read(s.client).get("access_token"):
        raise auth.Problem("Вхід підтверджено, але доступу до моделей за підпискою немає.")
    query.effort = answers.resolve_effort(query, s.efforts)
    return StreamingResponse(
        answers.stream(query, store_for(s), s.client),
        media_type="application/x-ndjson",
        headers={"X-Accel-Buffering": "no"},
    )


class ReadAloud(BaseModel):
    text: str = Field(min_length=1, max_length=240)


@app.post("/api/voice")
async def read_aloud(fragment: ReadAloud):
    if remote or not voice.available():
        raise HTTPException(404)
    try:
        audio = await asyncio.wait_for(voice.synthesize(fragment.text), timeout=15)
    except Exception:
        raise auth.Problem("Не вдалося озвучити відповідь. Текст доступний у чаті.")
    return Response(content=audio, media_type="audio/wav", status_code=200 if audio else 204)


@app.websocket("/audio")
async def audio(ws: WebSocket):
    if not principal(ws) or ws.headers.get("origin") != origin(ws):
        return await ws.close(code=1008)
    await ws.accept()
    try:
        data = await asyncio.wait_for(ws.receive_json(), 8)
        current = find(ws, data["token"])
        access.limit(("audio", current.user), 20)
        language = data["language"]
        if language not in ("auto", "ru", "uk", "en"):
            raise ValueError()
    except Exception:
        await ws.close(code=1008)
        return
    key = ("stream", current.user if remote else data["token"])
    if key in active_audio or (website.enabled and len(active_audio) >= 6):
        return await ws.close(code=1008)
    active_audio.add(key)
    try:
        await speech.listen(
            ws,
            None if language == "auto" else language,
            lambda: bool(principal(ws)) and sessions.get(data["token"]) is current,
            live=data.get("live") is True,
        )
    finally:
        active_audio.discard(key)


active_audio = set()


# The Windows MIME registry may otherwise serve the PDF.js worker as text/plain.
mimetypes.add_type("text/javascript", ".mjs")
app.mount(
    "/", StaticFiles(directory=Path(__file__).resolve().parents[1] / "dist", html=True, check_dir=False)
)
