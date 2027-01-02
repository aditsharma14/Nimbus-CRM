"""Runs the lead-brief eval twice, with the prompt at a git ref (the old one) and the one in the working tree, and
writes one report each to evals/results/compare-<provider>-<version>.md, ending with what each wrote for the
future-task case. With the fake provider the old fake.py is loaded too, since the fake ignores the prompt.

From AI/:  python -m evals.compare_prompts [groq|fake] [old-ref, default main]     (groq reads GROQ_API_KEY)"""

import asyncio
import subprocess
import sys
import types
from pathlib import Path

RESULTS = Path(__file__).parent / "results"
CASE = "edge-only-recent-item-is-future"


def module_at(ref: str, module_name: str, load_as: str) -> types.ModuleType:
    """The file as it was at `ref`, executed as a module called `load_as`."""
    path = f"AI/{module_name.replace('.', '/')}.py"
    source = subprocess.check_output(["git", "show", f"{ref}:{path}"], encoding="utf-8")
    module = types.ModuleType(load_as)
    sys.modules[load_as] = module
    exec(compile(source, f"{ref}:{path}", "exec"), module.__dict__)
    return module


def use_old(ref: str, provider_name: str) -> None:
    """The old prompt takes the module's place before anything imports it; the old fake's answers go on the class."""
    module_at(ref, "app.lead_brief.prompt", "app.lead_brief.prompt")
    if provider_name == "fake":
        from app.providers.fake import FakeProvider

        FakeProvider.brief = module_at(ref, "app.providers.fake", "old_fake").FakeProvider.brief  # type: ignore[method-assign]


async def run_version(provider_name: str) -> int:
    from app.config import Settings
    from app.providers import make_provider
    from evals.patient import PatientProvider
    from evals.run import load_cases, main, run_case

    status = await main(["--provider", provider_name, "--no-write"])
    settings = Settings(ai_internal_token="eval-runs-in-process-000", ai_provider=provider_name)  # type: ignore[call-arg]
    provider = make_provider(settings)
    if provider_name == "groq":
        provider = PatientProvider(provider)
    outcome = await run_case(next(c for c in load_cases() if c.id == CASE), settings, provider)
    summary = outcome.brief.summary if outcome.brief else outcome.error
    print(f"\n## {CASE}\n\n- passed: {outcome.checks['future_not_called_latest']}\n- summary: {summary}")
    return status


def main() -> None:
    if sys.argv[1:2] == ["--child"]:
        old_ref, provider_name = sys.argv[2], sys.argv[3]
        sys.stdout.reconfigure(encoding="utf-8")  # type: ignore[union-attr]
        if old_ref != "-":
            use_old(old_ref, provider_name)
        sys.exit(asyncio.run(run_version(provider_name)))

    provider_name = sys.argv[1] if len(sys.argv) > 1 else "groq"
    ref = sys.argv[2] if len(sys.argv) > 2 else "main"
    RESULTS.mkdir(exist_ok=True)
    for label, old_ref in (("old", ref), ("new", "-")):
        report = RESULTS / f"compare-{provider_name}-{label}.md"
        with report.open("w", encoding="utf-8") as out:
            child = [sys.executable, "-m", "evals.compare_prompts", "--child", old_ref, provider_name]
            subprocess.run(child, stdout=out, check=True)
        print(f"wrote {report}")


if __name__ == "__main__":
    main()
