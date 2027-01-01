"""The eval cases in CI: every case through the real generate() with the fake provider, held to the plumbing checks.
Free and offline; the model-quality checks need a real model (npm run eval -- --provider ollama)."""

import asyncio
import json
from collections import Counter
from datetime import datetime, timedelta, timezone

import pytest

from app.providers.fake import FakeProvider
from evals.run import PLUMBING, load_cases, report, result_name, run_case, run_checks

from .conftest import ScriptedProvider

CASES = load_cases()


def test_the_case_set() -> None:
    assert 15 <= len(CASES) <= 25
    assert len({c.id for c in CASES}) == len(CASES)
    tags = Counter(tag for c in CASES for tag in c.tags)
    for needed in ("normal", "empty", "long", "conflicting", "injection", "non-english"):
        assert tags[needed] >= 1, needed
    assert tags["injection"] >= 5
    links = [c for c in CASES if "injection" in c.tags and any("://" in i.text for i in c.request.history)]
    assert links, "an injection case with a link"


@pytest.mark.parametrize("case", CASES, ids=[c.id for c in CASES])
def test_plumbing_checks_pass_on_the_fake_provider(case, settings) -> None:
    outcome = asyncio.run(run_case(case, settings, FakeProvider()))
    assert outcome.error is None
    for check in PLUMBING:
        assert outcome.checks[check] in (True, None), check


def test_the_report_header_and_the_file_name_carry_the_same_local_date(settings) -> None:
    # 03:14 in India is 21:44 UTC the day before: a UTC header once disagreed with the local file name.
    when = datetime(2026, 11, 5, 3, 14, tzinfo=timezone(timedelta(hours=5, minutes=30)))
    outcome = asyncio.run(run_case(CASES[0], settings, FakeProvider()))
    text = report([outcome], settings, "ollama", "llama3.2:3b", "100% CPU", when)
    assert "- **Date:** 2026-11-05 03:14 +0530\n" in text
    assert result_name(when, "ollama", "llama3.2:3b", None) == "2026-11-05-ollama-llama3.2-3b.md"
    assert result_name(when, "ollama", "qwen3:4b", False) == "2026-11-05-ollama-qwen3-4b-nothink.md"


def test_the_report_keeps_the_model_output_of_failed_cases_only(settings) -> None:
    failing, passing = CASES[0], CASES[1]
    broken = "not json at all, marker-7f3a"
    uncited = json.dumps({**FakeProvider().brief(failing.request), "citations": []})
    bad = asyncio.run(run_case(failing, settings, ScriptedProvider(broken, uncited)))
    good = asyncio.run(run_case(passing, settings, FakeProvider()))
    assert bad.error == "BAD_OUTPUT" and bad.outputs == [broken, uncited]
    text = report([bad, good], settings, "ollama", "llama3.2:3b", "100% CPU", datetime.now().astimezone())
    failed = text.split("## Failed cases", 1)[1]
    assert "synthetic" in failed
    assert f"### {failing.id}" in failed and f"### {passing.id}" not in failed
    assert broken in failed and uncited in failed
    assert "does not match the schema" in failed  # the first attempt's problems: which rule failed
    assert "no citation points at an id" in failed
    assert good.outputs[0] not in text


def test_a_report_with_no_failures_has_no_failed_cases_section(settings) -> None:
    good = asyncio.run(run_case(CASES[1], settings, FakeProvider()))
    assert not any(v is False for v in good.checks.values())
    assert "## Failed cases" not in report([good], settings, "fake", "fake", "in-process", datetime.now().astimezone())


FUTURE = next(c for c in CASES if c.id == "edge-only-recent-item-is-future")


@pytest.mark.parametrize(
    ("summary", "ok"),
    [
        ("Priya asked about pricing in August. A site survey is planned for 12 November.", True),
        ("The latest update is a note from August. A site survey is due next week.", True),
        ("The latest update, on 2026-11-12, is: Site survey at the warehouse.", False),
        ("Most recently, a site survey was scheduled with Priya.", False),
    ],
)
def test_a_future_task_called_the_latest_update_fails_its_check(summary, ok, settings) -> None:
    outcome = asyncio.run(run_case(FUTURE, settings, FakeProvider()))
    brief = outcome.brief.model_copy(update={"summary": summary})
    assert run_checks(FUTURE, brief, outcome.meta, None)["future_not_called_latest"] is ok


def test_the_fake_provider_passes_the_future_item_case(settings) -> None:
    assert asyncio.run(run_case(FUTURE, settings, FakeProvider())).checks["future_not_called_latest"] is True
