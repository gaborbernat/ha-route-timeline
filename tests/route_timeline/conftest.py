from __future__ import annotations

import pytest

from route_timeline.timeline import Settings


@pytest.fixture
def settings() -> Settings:
    return Settings(radius_m=120, minimum_s=240, activity_minimum_s={"Walking": 480}, accuracy_m=100, speed_kmh=300)
