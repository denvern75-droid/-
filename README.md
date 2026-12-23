# 텍스트 액션 (Windows · Claude 연계)

맥 PopClip 방식의 윈도우용 업무 보조 도구임. 아무 프로그램에서 글을 선택하고 `Ctrl+Alt+Space`를 누르면 아래 변환을 바로 적용함.

| 키 | 액션 |
|---|---|
| 1 | 개조식 변환 (~함/~임/~됨) |
| 2 | 공문 윤문 |
| 3 | 3줄 요약 |
| 4 | 쉬운 말(이지리드) |
| 5 | 법령 근거 점검 |
| 6 | 대체텍스트 작성 |

## 설치·실행

```bat
pip install -r requirements.txt
setx ANTHROPIC_API_KEY "발급받은키"
python -m textaction
```

- 명령줄 점검: `python -m textaction --action gaejosik --text "검토 결과 문제가 없습니다."`
- 모델 변경: `setx TEXTACTION_MODEL "claude-haiku-5-5"` (비용 절감용)

### OpenAI 키로 사용 (헤르메스에 등록된 키 재사용)

```bat
setx TEXTACTION_PROVIDER "openai"
setx OPENAI_API_KEY "헤르메스에_등록된_OpenAI_키"
setx TEXTACTION_MODEL "헤르메스에서_쓰는_모델명"
```

- 명령 프롬프트를 새로 열어야 설정이 적용됨
- 키가 `sk-or-`로 시작하면 OpenRouter 키임 → OpenAI용으로는 작동하지 않음
- exe 빌드: `build_windows.bat` 실행 → `dist\TextAction.exe`

## 폴더 비서 (2호, AI·API 키 불필요)

다운로드 폴더 등에 쌓인 파일을 규칙대로 분류함. 기본은 미리보기이며, 삭제·덮어쓰기 없이 이동하고 되돌리기 기록을 남김.

```bat
python -m folder_assistant "%USERPROFILE%\Downloads" "D:\업무정리"            :: 미리보기
python -m folder_assistant "%USERPROFILE%\Downloads" "D:\업무정리" --apply    :: 실제 이동
python -m folder_assistant "%USERPROFILE%\Downloads" "D:\업무정리" --watch 60 :: 60초마다 자동 정리
python -m folder_assistant --undo "D:\업무정리\폴더비서_이동기록.csv"         :: 되돌리기
```

- 분류 규칙: `folder_assistant/rules.json` (근무기록부·근무일지 → 참여자별·월별, 공문 → 월별, 회의록 → 연도별, 사진 → 월별)
- 시험: `python -m unittest discover tests`

- 기획·비용·리스크: [docs/01_기획서_윈도우용_Claude_업무도구.md](docs/01_기획서_윈도우용_Claude_업무도구.md)
- AI 맞춤 프로그램 제작 절차·요청서 양식: [docs/02_AI_맞춤프로그램_제작절차.md](docs/02_AI_맞춤프로그램_제작절차.md)
- 그록 영상 분석 프롬프트: [docs/03_그록_영상분석_프롬프트.md](docs/03_그록_영상분석_프롬프트.md)
- 헤르메스 텔레그램 설정·요청문: [docs/04_헤르메스_텔레그램_요청문.md](docs/04_헤르메스_텔레그램_요청문.md)
- 클로드 데스크톱 인계서: [docs/05_인계서_클로드데스크톱.md](docs/05_인계서_클로드데스크톱.md)
