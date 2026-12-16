from __future__ import annotations

from typing import TYPE_CHECKING

import pytest

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory


@pytest.fixture
def fixed_day(freezer: FrozenDateTimeFactory) -> None:
    # Tests place their data at points of "today", so the day they run on must not come from the wall clock. The
    # frozen clock also drives the event loop, and a jump hours ahead fires the websocket heartbeat with no client
    # reading the pong, which closes the connection: starting in the evening keeps today's noon behind the clock.
    freezer.move_to("2026-06-10T18:00:00-07:00")
