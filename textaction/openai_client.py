"""OpenAI API 호출부 (헤르메스에 등록된 OpenAI 키 재사용용).

- API 키: 환경변수 OPENAI_API_KEY
- 모델: 환경변수 TEXTACTION_MODEL (필수 — 헤르메스 설정의 모델명과 같게 입력)
"""
import os

import openai

from .actions import BASE_SYSTEM, Action
from .claude_client import ActionError


def run_action(action: Action, text: str, client: openai.OpenAI | None = None) -> str:
    if not text.strip():
        raise ActionError("선택된 텍스트가 없음. 텍스트를 드래그한 뒤 다시 실행 바람.")

    model = os.environ.get("TEXTACTION_MODEL")
    if not model:
        raise ActionError("TEXTACTION_MODEL 미설정임. 헤르메스에서 쓰는 OpenAI 모델명을 등록 바람.")

    client = client or openai.OpenAI()
    try:
        response = client.chat.completions.create(
            model=model,
            messages=[
                {"role": "system", "content": BASE_SYSTEM},
                {"role": "user", "content": f"[변환 지시]\n{action.instruction}\n\n[원문]\n{text}"},
            ],
        )
    except openai.AuthenticationError as e:
        raise ActionError("API 키 오류임. OPENAI_API_KEY 설정 확인 바람.") from e
    except openai.RateLimitError as e:
        raise ActionError("요청 한도 초과 또는 잔액 부족임. OpenAI 결제 상태 확인 바람.") from e
    except openai.NotFoundError as e:
        raise ActionError(f"모델명 오류임({model}). TEXTACTION_MODEL 확인 바람.") from e
    except openai.APIStatusError as e:
        raise ActionError(f"API 오류({e.status_code})임: {e.message}") from e
    except openai.APIConnectionError as e:
        raise ActionError("네트워크 연결 실패임. 인터넷 연결 확인 바람.") from e

    choice = response.choices[0]
    if choice.finish_reason == "content_filter":
        raise ActionError("해당 텍스트는 처리할 수 없다는 응답을 받음.")

    result = (choice.message.content or "").strip()
    if choice.finish_reason == "length":
        result += "\n\n[주의: 결과가 길어 일부 잘림]"
    return result
