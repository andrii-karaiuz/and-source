"""Claude Messages API. Only the user's explicitly connected Console API key is accepted."""

import hashlib
import json
import re
from dataclasses import dataclass, field

import httpx
from pydantic import BaseModel, SecretStr

from .auth import Problem

BASE = "https://api.anthropic.com/v1"


class Credentials(BaseModel):
    key: SecretStr


def api_key(secret: SecretStr) -> str:
    key = secret.get_secret_value().strip()
    if not re.fullmatch(r"sk-ant-api[A-Za-z0-9_-]{15,480}", key):
        raise Problem("Введіть API-ключ із Claude Console. Токени входу Claude не підтримуються.")
    return key


def headers(key: str):
    return {"x-api-key": key, "anthropic-version": "2023-06-01"}


def check(status: int):
    if status == 200:
        return
    raise Problem(
        {
            400: "Claude відхилив запит. Перевірте модель і доступні API-кредити.",
            401: "Anthropic не прийняв ключ. Підключіть чинний API-ключ.",
            402: "Недостатньо API-кредитів Anthropic.",
            403: "Ключ не має доступу до цієї операції або моделі Claude.",
            404: "Модель Claude недоступна. Оновіть підключення.",
            413: "Запит завеликий для Claude. Зменште обсяг контексту.",
            429: "Досягнуто ліміту Anthropic. Зачекайте й повторіть запит.",
            529: "Claude перевантажений. Повторіть запит пізніше.",
        }.get(status, "Не вдалося виконати запит до Anthropic.")
    )


@dataclass(frozen=True)
class Connection:
    # A session only remembers a fingerprint and a catalog. No recoverable key is saved.
    fingerprint: bytes = field(repr=False)
    models: frozenset[str]

    def verify(self, secret: SecretStr, model: str):
        if (
            hashlib.sha256(api_key(secret).encode()).digest() != self.fingerprint
            or model not in self.models
        ):
            raise Problem("Підключіть Claude і виберіть модель зі списку.")


async def connect(secret: SecretStr):
    key = api_key(secret)
    found = {}
    params = {"limit": 100}
    async with httpx.AsyncClient(timeout=25, follow_redirects=False) as http:
        for _ in range(20):
            reply = await http.get(BASE + "/models", params=params, headers=headers(key))
            check(reply.status_code)
            try:
                data = reply.json()
                for item in data["data"]:
                    identifier = item["id"]
                    if identifier.startswith("claude-"):
                        found[identifier] = item.get("display_name") or identifier
                if not data.get("has_more"):
                    break
                cursor = data["last_id"]
                if not cursor or params.get("after_id") == cursor:
                    raise ValueError()
                params["after_id"] = cursor
            except (KeyError, TypeError, ValueError, AttributeError) as exc:
                raise Problem("Не вдалося прочитати список моделей Claude.") from exc
        else:
            raise Problem("Anthropic не завершив передавання списку моделей.")
    if not found:
        raise Problem("Для цього API-ключа немає доступних моделей Claude.")
    return Connection(hashlib.sha256(key.encode()).digest(), frozenset(found)), [
        {"id": name, "label": label} for name, label in found.items()
    ]


def request_body(query, prompt):
    # Reuse And's source-grounding instructions, language, history, and evidence verbatim.
    blocks = []
    for item in prompt["input"][0]["content"]:
        if item["type"] == "input_text":
            blocks.append({"type": "text", "text": item["text"]})
        elif item["type"] == "input_image":
            prefix, data = item["image_url"].split(",", 1)
            if prefix not in ("data:image/jpeg;base64", "data:image/png;base64"):
                raise Problem("Непідтримуваний формат кадру.")
            blocks.append(
                {
                    "type": "image",
                    "source": {
                        "type": "base64",
                        "media_type": prefix[5:].split(";")[0],
                        "data": data,
                    },
                }
            )
    return {
        "model": query.model,
        "stream": True,
        "max_tokens": {"module": 2400, "overview": 4800}.get(query.task, 1800),
        "system": prompt.get("instructions", "Answer in plain text."),
        "messages": [{"role": "user", "content": blocks}],
    }


async def deltas(lines):
    received = False
    async for line in lines:
        if not line.startswith("data:"):
            continue
        event = json.loads(line[5:])
        kind = event.get("type")
        delta = event.get("delta", {})
        if kind == "error":
            check(
                {"rate_limit_error": 429, "overloaded_error": 529, "authentication_error": 401}.get(
                    event.get("error", {}).get("type"), 500
                )
            )
        if kind == "content_block_delta" and delta.get("type") == "text_delta" and delta.get("text"):
            received = True
            yield delta["text"]
        if kind == "message_delta" and delta.get("stop_reason") in (
            "max_tokens",
            "model_context_window_exceeded",
        ):
            raise Problem("Відповідь Claude неповна. Спробуйте коротший запит.")
        if kind == "message_stop":
            if not received:
                raise Problem("Claude не повернув текст.")
            return
    raise Problem("Потік Claude перервано до завершення відповіді.")
