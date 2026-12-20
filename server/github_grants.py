"""Ephemeral GitHub credentials. No signing keys or tokens go to the browser."""

import asyncio
from datetime import datetime
import secrets
import time

from cryptography.hazmat.primitives.ciphers.aead import AESGCM
import httpx
import jwt
from pydantic import SecretStr

from .auth import Problem

_cipher = AESGCM(AESGCM.generate_key(bit_length=256))
_api = "https://api.github.com"
_permissions = {"contents": "read", "metadata": "read"}


class Grants:
    """Bind ciphertext to this session, grant type and selected repository."""

    def __init__(self):
        self.binding = secrets.token_bytes(32)
        self.lock = asyncio.Lock()
        self.repo = None
        self.encrypted = None
        self.expires = 0

    def seal(self, token, purpose="user"):
        nonce = secrets.token_bytes(12)
        return nonce + _cipher.encrypt(nonce, token.encode(), self.binding + purpose.encode())

    def open(self, value, purpose="user"):
        if not value:
            return None
        return SecretStr(
            _cipher.decrypt(value[:12], value[12:], self.binding + purpose.encode()).decode()
        )

    async def for_repository(self, client_id, installation, repository, pem):
        if not installation or not repository:
            raise Problem("Не вдалося перевірити доступ до репозиторію GitHub.")
        scope = f"installation:{installation}:{repository}"
        async with self.lock:
            if self.repo == scope and time.time() + 60 < self.expires:
                return self.open(self.encrypted, scope)
            now = int(time.time())
            try:
                proof = jwt.encode(
                    {"iss": client_id, "iat": now - 60, "exp": now + 300}, pem, algorithm="RS256"
                )
            except (ValueError, TypeError, jwt.PyJWTError):
                raise Problem("Не вдалося підписати запит GitHub App. Повідомте власника And.") from None
            async with httpx.AsyncClient(timeout=20) as client:
                response = await client.post(
                    f"{_api}/app/installations/{installation}/access_tokens",
                    headers={"Authorization": "Bearer " + proof, "Accept": "application/vnd.github+json"},
                    json={"repository_ids": [repository], "permissions": _permissions},
                )
            if response.status_code != 201:
                raise Problem(
                    "GitHub не надав доступ для читання. Перевірте встановлення та дозволи And."
                )
            try:
                result = response.json()
                expires = datetime.fromisoformat(result["expires_at"].replace("Z", "+00:00")).timestamp()
                if (
                    expires <= now
                    or not result["token"]
                    or result["permissions"].get("contents") != "read"
                    or any(_permissions.get(k) != v for k, v in result["permissions"].items())
                    or (
                        "repositories" in result
                        and [r["id"] for r in result["repositories"]] != [repository]
                    )
                ):
                    raise ValueError()
            except (KeyError, TypeError, ValueError, AttributeError):
                raise Problem("Не вдалося підтвердити обмеження доступу GitHub App.") from None
            await self.revoke()
            self.repo = scope
            self.encrypted = self.seal(result["token"], scope)
            self.expires = expires
            return self.open(self.encrypted, scope)

    async def revoke(self):
        if not self.encrypted:
            return True
        key = self.open(self.encrypted, self.repo)
        self.encrypted = None
        self.repo = None
        self.expires = 0
        try:
            async with httpx.AsyncClient(timeout=8) as client:
                reply = await client.delete(
                    _api + "/installation/token",
                    headers={"Authorization": "Bearer " + key.get_secret_value()},
                )
            return reply.status_code in (204, 401)
        except httpx.HTTPError:
            return False
