"""FakeProvider's output is pinned by contracts/lead-brief-fake.json, which the Pages demo's JavaScript port
(frontend/src/demo/leadBrief.js) is also held to: change one without the other and a test fails."""

import json
from pathlib import Path

import pytest

from app.lead_brief.models import LeadBriefRequest
from app.providers.fake import FakeProvider

FIXTURE = json.loads((Path(__file__).parents[2] / "contracts" / "lead-brief-fake.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("entry", FIXTURE, ids=[str(i) for i in range(len(FIXTURE))])
def test_fake_provider_matches_the_fixture(entry) -> None:
    assert FakeProvider().brief(LeadBriefRequest.model_validate(entry["bundle"])) == entry["brief"]


def test_something_dated_ahead_or_still_open_is_never_the_latest_update() -> None:
    history = [
        {"id": "0" * 23 + "1", "kind": "note", "text": "Asked for a quote.", "date": "2026-11-01T10:00:00.000Z"},
        {
            "id": "0" * 23 + "2",
            "kind": "activity",
            "type": "meeting",
            "title": "Site visit",
            "text": "",
            "date": "2026-11-20T10:00:00.000Z",
            "status": "open",
        },
        {
            "id": "0" * 23 + "3",
            "kind": "activity",
            "type": "task",
            "title": "Chase payment",
            "text": "",
            "date": "2026-11-03T10:00:00.000Z",
            "status": "open",
        },
    ]
    request = LeadBriefRequest.model_validate({**FIXTURE[1]["bundle"], "today": "2026-11-05", "history": history})
    summary = FakeProvider().brief(request)["summary"]
    assert "There is 1 recorded update; the latest, on 2026-11-01, is: Asked for a quote." in summary


def test_a_lead_with_only_planned_work_has_had_no_update() -> None:
    history = [
        {
            "id": "0" * 23 + "2",
            "kind": "activity",
            "type": "task",
            "title": "Qualify",
            "text": "",
            "date": "2026-11-20T10:00:00.000Z",
            "status": "open",
        }
    ]
    request = LeadBriefRequest.model_validate({**FIXTURE[1]["bundle"], "today": "2026-11-05", "history": history})
    assert "Nothing has happened yet." in FakeProvider().brief(request)["summary"]
