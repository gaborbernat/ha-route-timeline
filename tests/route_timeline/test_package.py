from __future__ import annotations

from importlib.metadata import version

from route_timeline import __version__


def test_version() -> None:
    assert __version__ == version("ha-route-timeline")
