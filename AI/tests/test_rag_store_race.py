"""The search index's version guard when two writers meet (CRM-8): an older version never replaces a newer one or a
delete, in one process or across two, and the lock table does not grow. The cross-process cases need a real Qdrant
(a conditional upsert is Qdrant's; the in-process test client does not share state between two stores): they run against
QDRANT_TEST_URL, which CI sets with a service container, and are not generated without it."""

import asyncio
import os
import uuid

import pytest
from qdrant_client import models as q

from app.rag.store import _LOCK_STRIPES, Store, point_id

URL = os.environ.get("QDRANT_TEST_URL", "")
DIM = 4
VEC = [1.0, 0.0, 0.0, 0.0]


def make(url: str, name: str = "race") -> Store:
    return Store(url, f"{name}{uuid.uuid4().hex[:8]}", DIM)


def sibling(first: Store) -> Store:
    """A second store on the same collection: what another AI process is."""
    other = Store(URL, "unused", DIM)
    other.collection = first.collection
    return other


async def put(store: Store, org: str, rid: str, chunks: list[str], version: int) -> bool:
    return await store.upsert_record(
        org_id=org,
        record_type="note",
        record_id=rid,
        version=version,
        title="T",
        chunks=chunks,
        vectors=[VEC for _ in chunks],
    )


async def texts(store: Store, org: str) -> list[str]:
    hits = await store.search(org_id=org, dense=VEC, sparse_text="alpha beta gamma", limit=20)
    return sorted(h.text for h in hits)


@pytest.mark.anyio
async def test_the_lock_table_is_bounded_and_one_record_always_takes_the_same_lock() -> None:
    store = make("")
    for i in range(5000):
        store._lock(("org", "note", f"rec-{i}"))
    assert len(store._locks) == _LOCK_STRIPES
    assert store._lock(("org", "note", "x")) is store._lock(("org", "note", "x"))
    assert len({id(store._lock(("org", "note", f"r{i}"))) for i in range(500)}) > 1


@pytest.mark.anyio
async def test_one_writer_in_one_process_still_replaces_older_text_and_drops_longer_tails() -> None:
    store = make("")
    assert await put(store, "o", "r", ["alpha one", "beta two", "gamma three"], 1)
    assert await put(store, "o", "r", ["alpha newer"], 2)
    assert await texts(store, "o") == ["alpha newer"]
    assert not await put(store, "o", "r", ["alpha stale", "beta stale"], 1)
    assert await texts(store, "o") == ["alpha newer"]


@pytest.mark.anyio
async def test_the_same_record_written_at_once_in_one_process_ends_with_the_newest() -> None:
    store = make("")
    await asyncio.gather(*[put(store, "o", "r", [f"alpha v{v}", f"beta v{v}"], v) for v in (3, 1, 5, 2, 4)])
    assert await texts(store, "o") == ["alpha v5", "beta v5"]


class Pause:
    """Holds one store's call until released, to let a second process run in the gap."""

    def __init__(self, store: Store, method: str, wanted) -> None:  # type: ignore[no-untyped-def]
        self.reached, self.release = asyncio.Event(), asyncio.Event()
        real = getattr(store._client, method)

        async def hold(*args, **kwargs):  # type: ignore[no-untyped-def]
            if wanted(kwargs):
                self.reached.set()
                await self.release.wait()
            return await real(*args, **kwargs)

        setattr(store._client, method, hold)


def writes_chunks(kwargs: dict) -> bool:
    points = kwargs.get("points") or []
    return bool(points) and "text" in (points[0].payload or {})


def deletes_a_tail(kwargs: dict) -> bool:
    return "points_selector" in kwargs


if URL:

    @pytest.mark.anyio
    async def test_a_slow_older_write_in_another_process_never_replaces_or_adds_to_a_newer_one() -> None:
        a = make(URL, "x")
        b = sibling(a)
        try:
            pause = Pause(a, "upsert", writes_chunks)
            slow = asyncio.create_task(put(a, "o", "r", ["alpha old one", "beta old two"], 1))
            await pause.reached.wait()  # A passed its checks for version 1 and is about to write
            assert await put(b, "o", "r", ["alpha new only"], 3)
            pause.release.set()
            assert await slow is False
            assert await texts(b, "o") == ["alpha new only"]
        finally:
            await a._client.delete_collection(a.collection)

    @pytest.mark.anyio
    async def test_a_slow_write_in_another_process_never_brings_back_a_deleted_record() -> None:
        a = make(URL, "y")
        b = sibling(a)
        try:
            pause = Pause(a, "upsert", writes_chunks)
            slow = asyncio.create_task(put(a, "o", "r", ["alpha old one", "beta old two"], 1))
            await pause.reached.wait()
            await b.delete_record(org_id="o", record_type="note", record_id="r", version=2)
            pause.release.set()
            assert await slow is False
            assert await texts(b, "o") == []
            assert await b.count("o") == 0
            assert not await put(b, "o", "r", ["alpha again"], 1)
        finally:
            await a._client.delete_collection(a.collection)

    @pytest.mark.anyio
    async def test_a_delete_that_lands_after_the_chunks_were_written_still_removes_them() -> None:
        a = make(URL, "z")
        b = sibling(a)
        try:
            pause = Pause(a, "delete", deletes_a_tail)
            slow = asyncio.create_task(put(a, "o", "r", ["alpha one", "beta two"], 1))
            await pause.reached.wait()  # the chunks are written; the cleanup of the old tail is next
            await b.delete_record(org_id="o", record_type="note", record_id="r", version=2)
            pause.release.set()
            assert await slow is False
            assert await texts(b, "o") == []
        finally:
            await a._client.delete_collection(a.collection)

    @pytest.mark.anyio
    async def test_a_conditional_upsert_inserts_a_missing_point_even_when_its_filter_fails() -> None:
        """Why the answer is read back: Qdrant applies update_filter to points that exist, and inserts the rest."""
        store = make(URL, "w")
        await store.ensure()
        try:
            never = q.Filter(must=[q.FieldCondition(key="version", range=q.Range(lte=-1))])
            pid = point_id("o", "note", "r", 0)
            point = q.PointStruct(id=pid, vector={"dense": VEC}, payload={"version": 7})
            await store._client.upsert(store.collection, points=[point], update_filter=never, wait=True)
            assert (await store._client.retrieve(store.collection, [pid]))[0].payload == {"version": 7}
            newer = q.PointStruct(id=pid, vector={"dense": VEC}, payload={"version": 1})
            await store._client.upsert(store.collection, points=[newer], update_filter=never, wait=True)
            assert (await store._client.retrieve(store.collection, [pid]))[0].payload == {"version": 7}
        finally:
            await store._client.delete_collection(store.collection)
