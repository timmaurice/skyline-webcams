"""Fixtures for tests that set a config entry up the way Home Assistant does.

Most of the suite drives single functions. The entity naming, the device, the
entry's runtime data and the diagnostics are only what they are once Home
Assistant has run the setup, the platform and the entity registry over an
entry, so these tests go through the real thing.

`hass` below is that real thing, built with the steps bootstrap runs against
whatever core is installed. pytest-homeassistant-custom-component used to
provide it, but it pins one exact core and lags behind the releases. On top of
it come two stand-ins:

- `http` and `stream` are marked as loaded instead of being set up. `stream`
  needs PyAV, which the test requirements do not pull in, and nothing here
  plays video. `hass.http` is a mock, so the card's static path and the proxy
  view register against nothing.
- The scrape is patched out. The suite runs offline, and what these tests look
  at does not depend on the page.
"""

from __future__ import annotations

import time
from collections.abc import AsyncGenerator, Awaitable, Callable
from datetime import datetime
from pathlib import Path
from types import MappingProxyType
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from homeassistant import config_entries, loader
from homeassistant.bootstrap import async_load_base_functionality
from homeassistant.core import HomeAssistant
from homeassistant.setup import async_setup_component

from custom_components.skylinewebcams.const import CONF_URL, DOMAIN

CAMERA_URL = (
    "https://www.skylinewebcams.com/en/webcam/deutschland/bayern/schwangau/"
    "schloss-neuschwanstein.html"
)
STREAM_URL = "https://hd-auth.skylinewebcams.com/live.m3u8?a=secret-token"


@pytest.fixture
async def hass(tmp_path: Path) -> AsyncGenerator[HomeAssistant]:
    """Return a running-loop Home Assistant that loads custom_components/."""
    hass = HomeAssistant(str(tmp_path))
    hass.config.skip_pip = True
    hass.config_entries = config_entries.ConfigEntries(hass, {})
    loader.async_setup(hass)
    assert await async_load_base_functionality(hass)
    # Since 2026.12 a real http setup binds port 8123 and probes the network.
    hass.config.components.add("http")
    yield hass
    await hass.async_stop(force=True)


class MockConfigEntry(config_entries.ConfigEntry):
    """A config entry with defaults for every field a test does not care about."""

    def __init__(
        self,
        *,
        domain: str,
        data: dict[str, Any] | None = None,
        options: dict[str, Any] | None = None,
        title: str = "Mock Title",
        unique_id: str | None = None,
        version: int = 1,
        minor_version: int = 1,
        source: str = config_entries.SOURCE_USER,
    ) -> None:
        """Initialize."""
        super().__init__(
            data=data or {},
            discovery_keys=MappingProxyType({}),
            domain=domain,
            minor_version=minor_version,
            options=options or {},
            source=source,
            subentries_data=None,
            title=title,
            unique_id=unique_id,
            version=version,
        )

    def add_to_hass(self, hass: HomeAssistant) -> None:
        """Register the entry without setting it up, as a stored entry would be.

        The manager has no public call for that: `async_add` also sets it up.
        """
        hass.config_entries._entries[self.entry_id] = self

    async def start_reconfigure_flow(
        self, hass: HomeAssistant
    ) -> config_entries.ConfigFlowResult:
        """Open the reconfigure flow the way the entry's menu does."""
        return await hass.config_entries.flow.async_init(
            self.domain,
            context={
                "source": config_entries.SOURCE_RECONFIGURE,
                "entry_id": self.entry_id,
            },
        )


def async_fire_time_changed(hass: HomeAssistant, utc_datetime: datetime) -> None:
    """Run the loop timers that are due by `utc_datetime`, as if it were now.

    The integration schedules only through async_call_later, which sits on the
    loop's call_at, so running those handles is all the time travel needed here.
    """
    deadline = hass.loop.time() + utc_datetime.timestamp() - time.time()
    for handle in list(hass.loop._scheduled):
        if not handle.cancelled() and handle.when() <= deadline:
            handle._run()
            handle.cancel()


def make_entry(
    hass: HomeAssistant,
    *,
    title: str = "Neuschwanstein",
    url: str = CAMERA_URL,
    unique_id: str = "skylinewebcams.com/webcam/neuschwanstein",
) -> MockConfigEntry:
    """A config entry as the current config flow writes it."""
    entry = MockConfigEntry(
        domain=DOMAIN,
        title=title,
        data={CONF_URL: url},
        unique_id=unique_id,
        version=2,
    )
    entry.add_to_hass(hass)
    return entry


def _no_scrape():
    return patch(
        "custom_components.skylinewebcams.camera.SkylineWebcamsCamera"
        "._fetch_stream_url",
        AsyncMock(return_value=STREAM_URL),
    )


@pytest.fixture
def stand_ins(hass: HomeAssistant) -> None:
    """The http and stream stand-ins described at the top of this file."""
    hass.http = MagicMock()
    hass.http.async_register_static_paths = AsyncMock()
    hass.config.components.update({"http", "stream", "ffmpeg"})


@pytest.fixture
def setup_entry(
    hass: HomeAssistant, stand_ins: None
) -> Callable[[MockConfigEntry], Awaitable[None]]:
    """Return a coroutine that sets an entry up through Home Assistant."""

    async def _setup(entry: MockConfigEntry) -> None:
        with _no_scrape():
            assert await hass.config_entries.async_setup(entry.entry_id)
            await hass.async_block_till_done()

    return _setup


@pytest.fixture
def setup_yaml(hass: HomeAssistant, stand_ins: None) -> Callable[..., Awaitable[None]]:
    """Return a coroutine that sets YAML cameras up through the camera platform."""

    async def _setup(*cameras: dict) -> None:
        with _no_scrape():
            assert await async_setup_component(
                hass, "camera", {"camera": list(cameras)}
            )
            await hass.async_block_till_done()

    return _setup
