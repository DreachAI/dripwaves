"""Small stdlib SSE adapters. Credentials are read only from an explicit key_env."""

from __future__ import annotations

import http.client
import json
import os
import re
import time
from dataclasses import asdict, dataclass, field
from urllib.parse import urlsplit


BASE_URLS = {
    "local_vllm": "http://127.0.0.1:18080/v1",
    "openai": "https://api.openai.com/v1",
    "openrouter": "https://openrouter.ai/api/v1",
    "gemini": "https://generativelanguage.googleapis.com/v1beta/openai",
    "anthropic": "https://api.anthropic.com/v1",
}
DEFAULT_MAX_TOKENS = 32_768

# List USD per million (input, output) tokens, used when neither the stream nor the caller states a price.
# Keyed by the model name after any router prefix (`google/gemini-4-neon` -> `gemini-4-neon`).
MODEL_PRICES = {
    "gemini-4-neon": (0.50, 3.00),
    "gemini-4-hydrogen": (0.25, 1.50),
    "gpt-6.2-sol": (2.00, 8.00),
    "claude-fable-5-1": (5.00, 25.00),
}


class InfraError(RuntimeError):
    """Transport, rate limit, authentication or provider failure; not a model failure."""


class ModelLimitError(RuntimeError):
    """A model trajectory reached a provider generation or context limit."""


def _is_context_error(body) -> bool:
    if isinstance(body, list) and body:
        body = body[0]
    error = body.get("error", body) if isinstance(body, dict) else None
    if not isinstance(error, dict):
        return False
    codes = ("context_length_exceeded", "context_window_exceeded", "prompt_too_long", "input_too_long",
             "request_too_large")
    return error.get("code") in codes or error.get("type") in codes or bool(re.search(
        r"maximum context length|prompt is too long|input length and max_tokens exceed context limit"
        r"|input token count .* exceeds the maximum number of tokens|longer than the maximum model length",
        str(error.get("message", "")), re.I,
    ))


@dataclass
class Turn:
    content: str = ""
    reasoning: str = ""
    tool_calls: list[dict] = field(default_factory=list)
    ttft_ms: float | None = None
    decode_tok_s: float | None = None
    wall_s: float = 0.0
    prompt_tokens: int | None = None
    reasoning_tokens: int | None = None
    completion_tokens: int | None = None
    cached_tokens: int | None = None
    cost_usd: float | None = None
    finish_reason: str | None = None
    # Anthropic thinking blocks with their signatures, echoed verbatim on the next request.
    thinking_blocks: list[dict] = field(default_factory=list)

    def to_dict(self) -> dict:
        return asdict(self)


def split_thinking(text: str) -> tuple[str, str]:
    thoughts = re.findall(r"<think>(.*?)(?:</think>|$)", text, flags=re.S)
    return re.sub(r"<think>.*?(?:</think>|$)", "", text, flags=re.S), "".join(thoughts)


def _events(response):
    """SSE frames, including CRLF, comments and multi-line data."""
    data = []
    while True:
        raw = response.readline()
        if not raw:
            if data:
                yield "\n".join(data)
            return
        line = raw.decode("utf-8").rstrip("\r\n")
        if line == "":
            if data:
                yield "\n".join(data)
                data.clear()
        elif line.startswith("data:"):
            data.append(line[5:].lstrip(" "))


def _anthropic_messages(messages: list[dict]) -> tuple[str, list[dict]]:
    system = "\n".join(m["content"] for m in messages if m["role"] == "system")
    converted = []
    for message in messages:
        role = message["role"]
        if role == "system":
            continue
        if role == "tool":
            role, content = "user", [{"type": "tool_result", "tool_use_id": message["tool_call_id"],
                                     "content": message["content"]}]
        elif message.get("tool_calls"):
            content = ([{"type": "text", "text": message["content"]}] if message.get("content") else [])
            content += [
                {"type": "tool_use", "id": call["id"], "name": call["function"]["name"],
                 "input": json.loads(call["function"]["arguments"] or "{}")}
                for call in message["tool_calls"]
            ]
        else:
            content = [{"type": "text", "text": message["content"]}]
        if role == "assistant":  # Signed thinking must lead the assistant turn, unchanged.
            content = [dict(block) for block in message.get("thinking_blocks") or []] + content
        if converted and converted[-1]["role"] == role:
            converted[-1]["content"].extend(content)
        else:
            converted.append({"role": role, "content": content})
    return system, converted


class Provider:
    def __init__(
        self, provider: str, model: str, *, base_url: str | None = None,
        key_env: str | None = None, enable_thinking: bool = True, max_tokens: int = DEFAULT_MAX_TOKENS,
        temperature: float = 0.0, timeout: float = 180, retries: int = 3,
        backoff_s: float = 1, input_usd_per_million: float | None = None,
        output_usd_per_million: float | None = None, cached_usd_per_million: float | None = None,
    ):
        if provider not in BASE_URLS:
            raise ValueError(f"unknown provider: {provider}")
        if provider != "local_vllm" and (not key_env or not os.environ.get(key_env)):
            raise ValueError("remote providers require an explicit populated --key-env")
        self.provider, self.model = provider, model
        self.base_url, self.key_env = base_url or BASE_URLS[provider], key_env
        parsed = urlsplit(self.base_url)
        if parsed.scheme not in ("http", "https") or not parsed.hostname or parsed.username or parsed.query or parsed.fragment:
            raise ValueError("base_url must be an HTTP(S) endpoint without credentials/query/fragment")
        self.enable_thinking, self.max_tokens = enable_thinking, max_tokens
        self.temperature, self.timeout, self.retries, self.backoff_s = temperature, timeout, retries, backoff_s
        listed_input, listed_output = MODEL_PRICES.get(model.rsplit("/", 1)[-1].lower(), (None, None))
        self.prices = (listed_input if input_usd_per_million is None else input_usd_per_million,
                       listed_output if output_usd_per_million is None else output_usd_per_million,
                       cached_usd_per_million)

    def complete(self, messages: list[dict], tools: list[dict] | None = None) -> Turn:
        parsed = urlsplit(self.base_url)
        anthropic = self.provider == "anthropic"
        path = parsed.path.rstrip("/") + ("/messages" if anthropic else "/chat/completions")
        payload = {"model": self.model, "max_tokens": self.max_tokens, "temperature": self.temperature, "stream": True}
        headers = {"Content-Type": "application/json", "Accept": "text/event-stream", "Connection": "close"}
        if anthropic:
            system, converted = _anthropic_messages(messages)
            payload.update(messages=converted)
            if system:
                payload["system"] = system
            headers["anthropic-version"] = "2023-06-01"
            headers["x-api-key"] = os.environ[self.key_env]
            if tools:
                payload["tools"] = [{"name": t["function"]["name"], "description": t["function"].get("description", ""),
                                     "input_schema": t["function"]["parameters"]} for t in tools]
        else:
            payload.update(messages=messages, stream_options={"include_usage": True})
            if self.provider == "local_vllm":
                payload["chat_template_kwargs"] = {"enable_thinking": self.enable_thinking}
            if self.key_env:
                headers["Authorization"] = "Bearer " + os.environ[self.key_env]
            if tools:
                payload["tools"] = tools
        for attempt in range(self.retries + 1):
            start = time.perf_counter()
            connection_type = http.client.HTTPSConnection if parsed.scheme == "https" else http.client.HTTPConnection
            conn = connection_type(parsed.hostname, parsed.port, timeout=self.timeout)
            try:
                conn.request("POST", path, body=json.dumps(payload).encode(), headers=headers)
                response = conn.getresponse()
                if response.status == 429 or 500 <= response.status <= 599:
                    response.read()
                    if attempt == self.retries:
                        raise InfraError(f"HTTP {response.status}; retries exhausted")
                    time.sleep(self.backoff_s * 2 ** attempt)
                    continue
                if response.status in (400, 413):
                    try:
                        body = json.load(response)
                    except (UnicodeError, json.JSONDecodeError):
                        body = None
                    if _is_context_error(body):
                        raise ModelLimitError("provider context limit reached")
                if response.status != 200:
                    # Do not log arbitrary upstream bodies: they can echo credentials.
                    raise InfraError(f"provider HTTP {response.status}")
                return self._consume(response, start, anthropic)
            except (OSError, http.client.HTTPException, UnicodeError, json.JSONDecodeError) as exc:
                if attempt == self.retries:
                    raise InfraError(f"provider stream failed: {type(exc).__name__}") from exc
                time.sleep(self.backoff_s * 2 ** attempt)
            finally:
                conn.close()
        raise InfraError("provider exhausted retries")

    def _consume(self, response, start: float, anthropic: bool) -> Turn:
        turn, text, reasoning, calls, thinking = Turn(), [], [], {}, {}
        first, completed = None, False
        for frame in _events(response):
            if frame == "[DONE]":
                completed = True
                break
            event = json.loads(frame)
            if (not isinstance(event, dict) or "error" in event
                    or event.get("type") == "error" or event.get("object") == "error"):
                if _is_context_error(event):
                    raise ModelLimitError("provider context limit reached")
                raise InfraError("provider SSE error")
            emitted = False
            usage = event.get("usage") or {}
            if anthropic:
                kind = event.get("type")
                if kind == "message_start":
                    usage = (event.get("message") or {}).get("usage") or {}
                elif kind == "content_block_start":
                    block = event["content_block"]
                    index = event["index"]
                    if block["type"] == "tool_use":
                        calls[index] = {"id": block["id"], "type": "function",
                                        "function": {"name": block["name"], "arguments": ""}}
                        if block.get("input"):
                            calls[index]["function"]["arguments"] = json.dumps(block["input"])
                        emitted = True
                    elif block["type"] in ("text", "thinking"):
                        value = block.get("text", block.get("thinking", ""))
                        (text if block["type"] == "text" else reasoning).append(value)
                        emitted = bool(value)
                        if block["type"] == "thinking":
                            thinking[index] = {"type": "thinking", "thinking": value,
                                               "signature": block.get("signature", "")}
                    elif block["type"] == "redacted_thinking":
                        thinking[index] = dict(block)
                elif kind == "content_block_delta":
                    delta = event["delta"]
                    if delta["type"] == "input_json_delta":
                        calls[event["index"]]["function"]["arguments"] += delta["partial_json"]
                    elif delta["type"] == "thinking_delta":
                        reasoning.append(delta["thinking"])
                        thinking[event["index"]]["thinking"] += delta["thinking"]
                    elif delta["type"] == "signature_delta":
                        thinking[event["index"]]["signature"] += delta["signature"]
                    elif delta["type"] == "text_delta":
                        text.append(delta["text"])
                    emitted = True
                elif kind == "message_delta":
                    turn.finish_reason = event.get("delta", {}).get("stop_reason")
                elif kind == "message_stop":
                    completed = True
                    break
                if "input_tokens" in usage:
                    cached = usage.get("cache_read_input_tokens", 0)
                    turn.cached_tokens = cached
                    turn.prompt_tokens = usage["input_tokens"] + cached + usage.get("cache_creation_input_tokens", 0)
                if "output_tokens" in usage:
                    turn.completion_tokens = usage["output_tokens"]
            else:
                for choice in event.get("choices", [])[:1]:
                    if choice.get("finish_reason"):
                        turn.finish_reason = choice["finish_reason"]
                    delta = choice.get("delta") or {}
                    if delta.get("content"):
                        text.append(delta["content"])
                        emitted = True
                    if delta.get("reasoning_content") or delta.get("reasoning"):
                        reasoning.append(delta.get("reasoning_content") or delta["reasoning"])
                        emitted = True
                    for pos, call in enumerate(delta.get("tool_calls") or []):
                        call_idx = call.get("index")
                        if call_idx is None:
                            cid = call.get("id") or ""
                            if cid:
                                existing = next((k for k, v in calls.items() if v["id"] == cid), None)
                                call_idx = existing if existing is not None else len(calls)
                            else:
                                call_idx = max(calls) if calls else pos
                        target = calls.setdefault(call_idx, {"id": "", "type": "function",
                                                             "function": {"name": "", "arguments": ""}})
                        if call.get("id") and target["id"] != call.get("id"):
                            target["id"] += call["id"]
                        if call.get("extra_content"):
                            target["extra_content"] = call["extra_content"]
                        for key in ("name", "arguments"):
                            target["function"][key] += (call.get("function") or {}).get(key) or ""
                        emitted = True
                if "prompt_tokens" in usage:
                    turn.prompt_tokens = usage["prompt_tokens"]
                if "completion_tokens" in usage:
                    turn.completion_tokens = usage["completion_tokens"]
                if "prompt_tokens_details" in usage:
                    turn.cached_tokens = (usage["prompt_tokens_details"] or {}).get("cached_tokens")
                # Gemini's OpenAI-compatible endpoint may report thoughts natively instead of OpenAI's details.
                thoughts = (usage.get("completion_tokens_details") or {}).get(
                    "reasoning_tokens", usage.get("thoughts_token_count"))
                if thoughts is not None:
                    turn.reasoning_tokens = thoughts
                if "cost" in usage:
                    turn.cost_usd = usage["cost"]
            if emitted and first is None:
                first = time.perf_counter()
        if not completed:
            raise InfraError("truncated SSE stream (no completion marker)")
        end = time.perf_counter()
        turn.content, inline_reasoning = split_thinking("".join(text))
        turn.reasoning = "".join(reasoning) + inline_reasoning
        turn.tool_calls = [calls[index] for index in sorted(calls)]
        turn.thinking_blocks = [thinking[index] for index in sorted(thinking)]
        turn.wall_s = end - start
        if first is not None:
            turn.ttft_ms = (first - start) * 1000
            if turn.completion_tokens is not None:
                turn.decode_tok_s = max(0, turn.completion_tokens - 1) / max(end - first, 1e-6)
        if self.provider == "local_vllm":
            turn.cost_usd = 0.0
        elif turn.cost_usd is None and None not in (turn.prompt_tokens, turn.completion_tokens, *self.prices[:2]):
            cached = turn.cached_tokens or 0
            input_price, output_price, cached_price = self.prices
            if not cached or cached_price is not None:
                turn.cost_usd = ((turn.prompt_tokens - cached) * input_price
                                 + cached * (cached_price or 0) + turn.completion_tokens * output_price) / 1e6
        return turn
