import threading
from types import SimpleNamespace

import pytest

from gateway import session_ancillary as a
from persistence.core.interactive_read import interactive_read_active
from persistence.sqlite._holder import StoreHolder


@pytest.mark.asyncio
@pytest.mark.parametrize('kind', ['subagents', 'processes'])
async def test_only_poll_lineage_skips_token_writer(monkeypatch, kind):
    live = SimpleNamespace(event_stream=SimpleNamespace(lock=threading.Lock()))
    conn = SimpleNamespace(authority=SimpleNamespace(sessions={'s': live}))
    ref = SimpleNamespace(session_id='s')
    monkeypatch.setattr(a, 'authorize', lambda *args: None)
    calls = []
    holder = SimpleNamespace(flush_token_counts=lambda timeout=5: calls.append(timeout))

    def lineage(*args):
        StoreHolder.flush_for_read(holder)
        return frozenset({'s'})

    monkeypatch.setattr(a, 'physical_target', lambda *args: 's')
    monkeypatch.setattr(a, '_process_lineage', lineage)
    monkeypatch.setattr(a, '_compression_lineage', lineage)
    monkeypatch.setattr(a, '_project', lambda *args: (interactive_read_active(), args[4 if kind == 'processes' else 5]))
    assert await a.read(conn, ref, {}, kind=kind) == (False, frozenset({'s'}))
    assert calls == [0.0]
    assert not interactive_read_active()
