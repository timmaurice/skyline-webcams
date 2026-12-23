"""A stream that is dead whatever URL the page gives must not hammer the site.

A webcam that is blocked in the viewer's country gets a new URL from every look
at its page and answers `copyright_violation` on each of them. The player
reloads the playlist every few seconds, and each reload used to cost a page and
two playlists.

The async cases run on pytest-asyncio in auto mode, configured in pytest.ini.
"""

import types

import pytest

from custom_components.skylinewebcams.camera import (
    FORCE_AFTER_SECONDS,
    SkylineWebcamsCamera,
    SkylineWebcamsHlsProxyView,
)
from custom_components.skylinewebcams.const import DOMAIN

PAGE_URL = "https://www.skylinewebcams.com/en/webcam/test.html"
DEAD = "#EXTM3U\n#EXTINF:6.0,\ncopyright_violation.ts\n"
ALIVE = "#EXTM3U\n#EXTINF:6.0,\nseg1.ts\n"


class FakeResponse:
    status = 200
    headers = {"Content-Type": "application/vnd.apple.mpegurl"}

    def __init__(self, text):
        self._text = text

    async def text(self):
        return self._text

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False


class FakeSite:
    """A page with a new token every time, and a playlist per token."""

    def __init__(self):
        self.pages = 0
        self.playlists = 0
        self.dead_tokens = set()
        self.player = "source: 'livee.m3u8?a=token{}'"

    def get(self, url, headers=None):
        if url == PAGE_URL:
            self.pages += 1
            return FakeResponse(self.player.format(self.pages))
        self.playlists += 1
        token = int(url.rpartition("token")[2])
        return FakeResponse(DEAD if token in self.dead_tokens else ALIVE)


@pytest.fixture
def site():
    return FakeSite()


@pytest.fixture
def camera(site):
    async def run(func, *args):
        return func(*args)

    camera = SkylineWebcamsCamera(
        hass=types.SimpleNamespace(async_add_executor_job=run),
        url=PAGE_URL,
        name="Test Cam",
        unique_id="test",
        entry_id="cam1",
    )
    camera.get_session = lambda: site
    return camera


async def reload_playlist(camera):
    view = SkylineWebcamsHlsProxyView(
        types.SimpleNamespace(
            data={DOMAIN: {"cam1": camera}},
            config_entries=types.SimpleNamespace(async_entries=lambda domain: []),
        )
    )
    key = f"{camera.proxy_token}.m3u8"
    return await view.get(types.SimpleNamespace(path=key, query={}), key)


async def test_a_dead_stream_costs_one_page_not_one_per_reload(site, camera):
    site.dead_tokens = set(range(100))

    for _ in range(5):
        await reload_playlist(camera)

    assert site.pages == 1
    assert site.playlists == 5


async def test_a_dead_stream_without_a_new_url_costs_one_page_as_well(site, camera):
    """The page answers but has no stream on it any more."""
    await reload_playlist(camera)
    site.dead_tokens = {1}
    site.player = ""
    camera._last_fetch -= FORCE_AFTER_SECONDS

    for _ in range(5):
        await reload_playlist(camera)

    assert site.pages == 2


async def test_an_expired_token_is_replaced_within_the_same_reload(site, camera):
    await reload_playlist(camera)
    site.dead_tokens = {1}
    camera._last_fetch -= FORCE_AFTER_SECONDS

    response = await reload_playlist(camera)

    assert site.pages == 2
    assert response.status == 200
    segment = camera.resolve_segment_url(response.body.decode().rpartition("?seg=")[2])
    assert segment.endswith("/seg1.ts?a=token2")
