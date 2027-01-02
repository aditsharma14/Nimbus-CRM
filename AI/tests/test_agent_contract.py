"""The tool list is shared with Express: both are checked against contracts/agent-tools.json."""

import json
from pathlib import Path

from app.agent.models import TOOLS
from app.agent.prompt import TOOL_DOC

CONTRACT = json.loads((Path(__file__).parents[2] / "contracts" / "agent-tools.json").read_text(encoding="utf-8"))


def test_the_ai_service_knows_the_same_tools_and_arguments() -> None:
    assert set(TOOLS) == set(CONTRACT)
    for name, model in TOOLS.items():
        args = {
            (field.alias or key) + ("" if field.is_required() else "?") for key, field in model.model_fields.items()
        }
        assert args == set(CONTRACT[name]), name


def test_the_prompt_describes_every_tool() -> None:
    assert all(name in TOOL_DOC for name in CONTRACT)
