import json
import re
from collections import Counter
from dataclasses import dataclass, field
from typing import Any, Dict, Iterable, List, Optional, Protocol

import httpx
from pydantic import ValidationError

from app.schemas.ai import (
    WELLBEING_DISCLAIMER,
    AIProviderOutput,
    FallbackReason,
    WellbeingInsightResponse,
)

GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models"
MAX_EXTERNAL_TEXT_CHARS = 2000

# Conservative supplementary pre-screen for clearly explicit crisis language.
# IMPORTANT: Keyword matching is strictly a supplementary safeguard; it cannot
# reliably detect all distress and must never be treated as ruling out risk.
_EXPLICIT_CRISIS_PATTERNS = (
    re.compile(r"\bkill\s+myself\b", re.IGNORECASE),
    re.compile(r"\bend\s+my\s+life\b", re.IGNORECASE),
    re.compile(r"\bcommit\s+suicide\b", re.IGNORECASE),
    re.compile(r"\bsuicidal\b", re.IGNORECASE),
    re.compile(r"\bwant\s+to\s+die\b", re.IGNORECASE),
    re.compile(r"\bdon['’]?t\s+want\s+to\s+live\b", re.IGNORECASE),
    re.compile(r"\bhurt\s+myself\b", re.IGNORECASE),
    re.compile(r"\bharm\s+myself\b", re.IGNORECASE),
    re.compile(r"\bself[- ]?harm\b", re.IGNORECASE),
    re.compile(r"\btake\s+my\s+own\s+life\b", re.IGNORECASE),
)

_NON_CLINICAL_SYSTEM_INSTRUCTION = (
    "You are a gentle, non-clinical wellbeing reflection assistant inside MindSpace. "
    "Provide supportive, grounded reflections based strictly on the provided data. "
    "NEVER diagnose medical or psychiatric conditions, NEVER assign clinical labels, "
    "NEVER recommend medications, and NEVER invent user history not present in the input. "
    "Respond ONLY with a valid JSON object containing keys: "
    "'summary' (string), 'observations' (array of strings, up to 5), "
    "'reflection_prompts' (array of 1 to 5 strings), and "
    "'wellbeing_suggestions' (array of strings, up to 5)."
)


def contains_explicit_crisis_language(text: Optional[str]) -> bool:
    """Supplementary check for clearly explicit crisis/self-harm phrases."""
    if not isinstance(text, str) or not text.strip():
        return False
    return any(pattern.search(text) for pattern in _EXPLICIT_CRISIS_PATTERNS)


def screen_texts_for_crisis(texts: Iterable[Optional[str]]) -> bool:
    """Return True if any text triggers the supplementary crisis safeguard."""
    return any(contains_explicit_crisis_language(t) for t in texts)


def build_crisis_safety_response() -> WellbeingInsightResponse:
    """Return supportive non-clinical crisis guidance without inventing phone numbers."""
    return WellbeingInsightResponse(
        summary=(
            "It sounds like you may be going through a very difficult moment. "
            "MindSpace is a self-reflection tool and cannot provide emergency or crisis care, "
            "but real human support is available."
        ),
        observations=[
            "External AI generation was skipped to prioritize your safety.",
        ],
        reflection_prompts=[
            "Is there a trusted friend, family member, or healthcare professional you can reach out to right now?",
        ],
        wellbeing_suggestions=[
            "If you are in immediate danger, please contact your local emergency services right away.",
            "Reach out to a trusted person in your life or a local crisis support service in your country.",
            "Move to a safe, comfortable space and stay connected with someone you trust.",
        ],
        source="safety",
        fallback_reason="safety_intercept",
        safety_triggered=True,
        disclaimer=WELLBEING_DISCLAIMER,
    )


class AIProviderError(RuntimeError):
    """Safe internal provider error that never leaks secrets or raw upstream bodies."""

    def __init__(self, reason: FallbackReason, message: str = "AI provider failed.") -> None:
        super().__init__(message)
        self.reason: FallbackReason = reason


class CrisisSafeguardTriggered(Exception):
    """Raised before any external AI call when explicit crisis language is detected."""


@dataclass(frozen=True)
class MoodSummaryItem:
    mood: str
    intensity: Optional[int]
    recorded_at: str
    notes: Optional[str] = None


@dataclass(frozen=True)
class MoodReflectionContext:
    items: List[MoodSummaryItem] = field(default_factory=list)
    include_notes: bool = False


@dataclass(frozen=True)
class JournalReflectionContext:
    entry_date: str
    mood: Optional[str] = None
    tags: List[str] = field(default_factory=list)
    title: Optional[str] = None
    content: str = ""


class WellbeingAIProvider(Protocol):
    async def generate_mood_reflection(
        self, context: MoodReflectionContext
    ) -> AIProviderOutput: ...

    async def generate_journal_reflection(
        self, context: JournalReflectionContext
    ) -> AIProviderOutput: ...


class FallbackAIProvider:
    """Deterministic Python wellbeing provider that never calls external services."""

    async def generate_mood_reflection(
        self, context: MoodReflectionContext
    ) -> AIProviderOutput:
        items = context.items
        if not items:
            return AIProviderOutput(
                summary="You have not logged any mood check-ins yet.",
                observations=[
                    "No mood history is available to summarize right now.",
                ],
                reflection_prompts=[
                    "How are you feeling in this moment, and what is one word that describes it?",
                    "What small habit or pause could support you today?",
                ],
                wellbeing_suggestions=[
                    "Log a quick mood check-in whenever you want to start noticing patterns over time.",
                ],
            )

        counts = Counter(item.mood for item in items if item.mood)
        max_count = max(counts.values()) if counts else 0
        top_moods = sorted(m for m, c in counts.items() if c == max_count)

        intensities = [
            item.intensity
            for item in items
            if isinstance(item.intensity, int) and not isinstance(item.intensity, bool)
        ]

        observations: List[str] = [
            f"Based on {len(items)} recent mood {'check-in' if len(items) == 1 else 'check-ins'}.",
        ]

        if len(top_moods) == 1:
            observations.append(
                f"Most frequently logged mood: {top_moods[0]} ({max_count} of {len(items)})."
            )
            summary_mood_part = f"your most frequently logged mood was {top_moods[0]}"
        elif len(top_moods) > 1:
            joined = ", ".join(top_moods)
            observations.append(
                f"Tied most frequent moods: {joined} ({max_count} each)."
            )
            summary_mood_part = f"your most frequent moods were tied between {joined}"
        else:
            summary_mood_part = "your recent mood entries were reviewed"

        if intensities:
            avg_intensity = sum(intensities) / len(intensities)
            observations.append(
                f"Average logged intensity across {len(intensities)} "
                f"{'entry' if len(intensities) == 1 else 'entries'}: {avg_intensity:.1f}/10."
            )

        latest = items[0]
        summary = (
            f"Across {len(items)} recent {'entry' if len(items) == 1 else 'entries'}, "
            f"{summary_mood_part}, with your latest check-in recorded as {latest.mood}."
        )

        return AIProviderOutput(
            summary=summary,
            observations=observations,
            reflection_prompts=[
                "What activities, environments, or routines coincided with your steadier days?",
                "What felt most demanding recently, and what is one small boundary or break that might help?",
            ],
            wellbeing_suggestions=[
                "Try a brief paced breathing exercise or a 5-minute reset break during busy parts of your day.",
                "Continue logging check-ins consistently to observe your own rhythms over time.",
            ],
        )

    async def generate_journal_reflection(
        self, context: JournalReflectionContext
    ) -> AIProviderOutput:
        has_content = bool(context.content and context.content.strip())
        observations: List[str] = [
            f"Reflection generated locally for journal entry dated {context.entry_date}.",
        ]

        if context.mood:
            observations.append(f"Recorded mood for this entry: {context.mood}.")
        if context.tags:
            observations.append(
                f"Tags noted on this entry: {', '.join(context.tags[:5])}."
            )

        if not has_content:
            return AIProviderOutput(
                summary=f"No journal text was provided for {context.entry_date}.",
                observations=observations,
                reflection_prompts=[
                    "What is one moment from today you would like to put into words?",
                ],
                wellbeing_suggestions=[
                    "Even two or three honest sentences can help clear mental clutter.",
                ],
            )

        word_count = len(context.content.split())
        observations.append(f"Entry length: {word_count} {'word' if word_count == 1 else 'words'}.")

        summary = (
            f"You took time to write a {word_count}-word private reflection on {context.entry_date}."
        )

        return AIProviderOutput(
            summary=summary,
            observations=observations,
            reflection_prompts=[
                "Looking back at what you wrote, what part feels most important to revisit?",
                "What is one small, kind next step you can offer yourself after this reflection?",
            ],
            wellbeing_suggestions=[
                "Take a few slow breaths after journaling to transition gently back into your day.",
            ],
        )


def _truncate_text(text: Optional[str], max_chars: int = MAX_EXTERNAL_TEXT_CHARS) -> str:
    if not isinstance(text, str):
        return ""
    cleaned = text.strip()
    if len(cleaned) <= max_chars:
        return cleaned
    return cleaned[:max_chars]


def _extract_gemini_json_text(payload: Any) -> str:
    if not isinstance(payload, dict):
        raise AIProviderError("invalid_provider_response", "Unexpected Gemini payload.")
    candidates = payload.get("candidates")
    if not isinstance(candidates, list) or not candidates:
        raise AIProviderError("invalid_provider_response", "No candidates returned.")
    first = candidates[0]
    if not isinstance(first, dict):
        raise AIProviderError("invalid_provider_response", "Malformed candidate.")
    content = first.get("content")
    if not isinstance(content, dict):
        raise AIProviderError("invalid_provider_response", "Missing candidate content.")
    parts = content.get("parts")
    if not isinstance(parts, list) or not parts:
        raise AIProviderError("invalid_provider_response", "Missing content parts.")
    first_part = parts[0]
    if not isinstance(first_part, dict) or not isinstance(first_part.get("text"), str):
        raise AIProviderError("invalid_provider_response", "Missing text part.")
    return first_part["text"]


class GeminiAIProvider:
    """Direct Gemini REST API provider using httpx.AsyncClient."""

    def __init__(
        self,
        *,
        api_key: str,
        model: str,
        timeout_seconds: float = 10.0,
    ) -> None:
        if not api_key or not api_key.strip():
            raise AIProviderError("not_configured", "Gemini API key is not configured.")
        self._api_key = api_key.strip()
        self._model = model.strip()
        self._timeout_seconds = timeout_seconds

    def __repr__(self) -> str:
        return (
            f"GeminiAIProvider(model={self._model!r}, "
            f"timeout_seconds={self._timeout_seconds!r}, api_key='***')"
        )

    def _endpoint_url(self) -> str:
        # API key is NEVER placed in the URL; it is sent in the x-goog-api-key header.
        return f"{GEMINI_API_BASE}/{self._model}:generateContent"

    def _headers(self) -> Dict[str, str]:
        return {
            "Content-Type": "application/json",
            "Accept": "application/json",
            "x-goog-api-key": self._api_key,
        }

    async def _call_gemini(self, user_prompt: str) -> AIProviderOutput:
        request_body: Dict[str, Any] = {
            "systemInstruction": {
                "parts": [{"text": _NON_CLINICAL_SYSTEM_INSTRUCTION}]
            },
            "contents": [
                {
                    "role": "user",
                    "parts": [{"text": user_prompt}],
                }
            ],
            "generationConfig": {
                "responseMimeType": "application/json",
                "temperature": 0.4,
                "maxOutputTokens": 600,
            },
        }

        try:
            async with httpx.AsyncClient(timeout=self._timeout_seconds) as client:
                response = await client.post(
                    self._endpoint_url(),
                    headers=self._headers(),
                    json=request_body,
                )
        except httpx.TimeoutException as exc:
            raise AIProviderError(
                "provider_timeout", "AI provider request timed out."
            ) from exc
        except httpx.RequestError as exc:
            raise AIProviderError(
                "provider_unavailable", "AI provider could not be reached."
            ) from exc

        if response.status_code == 429:
            raise AIProviderError(
                "provider_rate_limited", "AI provider rate limit exceeded."
            )
        if response.status_code >= 400:
            raise AIProviderError(
                "provider_unavailable", "AI provider returned an error status."
            )

        try:
            outer_payload = response.json()
        except ValueError as exc:
            raise AIProviderError(
                "invalid_provider_response", "AI provider returned invalid JSON."
            ) from exc

        raw_text = _extract_gemini_json_text(outer_payload)

        try:
            parsed_output = json.loads(raw_text)
        except ValueError as exc:
            raise AIProviderError(
                "invalid_provider_response", "AI provider text was not valid JSON."
            ) from exc

        if not isinstance(parsed_output, dict):
            raise AIProviderError(
                "invalid_provider_response", "AI provider JSON must be an object."
            )

        try:
            return AIProviderOutput.model_validate(parsed_output)
        except ValidationError as exc:
            raise AIProviderError(
                "invalid_provider_response",
                "AI provider JSON did not match expected schema.",
            ) from exc

    async def generate_mood_reflection(
        self, context: MoodReflectionContext
    ) -> AIProviderOutput:
        if context.include_notes and screen_texts_for_crisis(
            item.notes for item in context.items
        ):
            raise CrisisSafeguardTriggered()

        minimized_items: List[Dict[str, Any]] = []
        for item in context.items:
            entry: Dict[str, Any] = {
                "mood": item.mood,
                "intensity": item.intensity,
                "recorded_at": item.recorded_at,
            }
            if context.include_notes and item.notes:
                entry["notes"] = _truncate_text(item.notes, 300)
            minimized_items.append(entry)

        prompt = (
            "Generate a brief, supportive, non-clinical mood reflection strictly based on "
            "these anonymized mood check-ins (JSON):\n"
            f"{json.dumps(minimized_items, ensure_ascii=False)}"
        )
        return await self._call_gemini(prompt)

    async def generate_journal_reflection(
        self, context: JournalReflectionContext
    ) -> AIProviderOutput:
        if screen_texts_for_crisis((context.title, context.content)):
            raise CrisisSafeguardTriggered()

        minimized_payload = {
            "entry_date": context.entry_date,
            "mood": context.mood,
            "tags": context.tags[:20],
            "title": _truncate_text(context.title, 200) if context.title else None,
            "content_excerpt": _truncate_text(context.content, MAX_EXTERNAL_TEXT_CHARS),
        }

        prompt = (
            "Generate a brief, supportive, non-clinical reflection strictly based on "
            "this anonymized journal entry excerpt (JSON):\n"
            f"{json.dumps(minimized_payload, ensure_ascii=False)}"
        )
        return await self._call_gemini(prompt)
