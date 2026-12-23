"""AI 제공사 선택.

TEXTACTION_PROVIDER 가 'openai' 또는 'anthropic' 이면 그대로 따르고,
미설정 시 ANTHROPIC_API_KEY 가 있으면 Claude, 없고 OPENAI_API_KEY 만 있으면 OpenAI를 씀.
"""
import os

from .actions import Action
from .claude_client import ActionError


def provider() -> str:
    chosen = os.environ.get("TEXTACTION_PROVIDER", "").strip().lower()
    if chosen in ("anthropic", "openai"):
        return chosen
    if os.environ.get("ANTHROPIC_API_KEY"):
        return "anthropic"
    if os.environ.get("OPENAI_API_KEY"):
        return "openai"
    raise ActionError("API 키가 없음. ANTHROPIC_API_KEY 또는 OPENAI_API_KEY 등록 바람.")


def run_action(action: Action, text: str) -> str:
    if provider() == "openai":
        from .openai_client import run_action as run
    else:
        from .claude_client import run_action as run
    return run(action, text)
