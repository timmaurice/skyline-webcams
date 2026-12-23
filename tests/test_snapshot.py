"""Tests for the still image taken from the stream with ffmpeg.

The stream host checks the Referer. ha-ffmpeg puts `extra_cmd` after `-i`, so
headers passed there are output options and never reach upstream. They have to
be input options, ahead of `-i`. The argv is built by ha-ffmpeg itself here, so
the test checks the order ffmpeg really gets.
"""

import asyncio
from unittest.mock import AsyncMock, patch

from haffmpeg.tools import ImageFrame

from custom_components.skylinewebcams.camera import (
    STILL_IMAGE_SECONDS,
    SkylineWebcamsCamera,
)

UPSTREAM = "https://hd-auth.skylinewebcams.com/live.m3u8?a=token"


async def test_a_snapshot_sends_the_referer_upstream(hass):
    camera = SkylineWebcamsCamera(
        hass=hass,
        url="https://www.skylinewebcams.com/en/webcam/test.html",
        name="Test Cam",
        unique_id="test",
        entry_id="cam1",
    )

    with (
        patch.object(
            camera, "get_fresh_stream_url", AsyncMock(return_value=UPSTREAM)
        ) as fresh,
        patch(
            "custom_components.skylinewebcams.camera.async_get_image",
            AsyncMock(return_value=b"jpeg"),
        ) as get_image,
    ):
        assert await camera.async_camera_image() == b"jpeg"

    # Only one page read per snapshot: the fresh URL call is cached anyway.
    fresh.assert_awaited_once()

    ffmpeg = ImageFrame("ffmpeg")
    ffmpeg._generate_ffmpeg_cmd(
        ["-an"],
        get_image.await_args.args[1],
        "-",
        get_image.await_args.kwargs.get("extra_cmd"),
    )
    argv = ffmpeg._argv
    assert argv[argv.index("-i") + 1] == UPSTREAM
    assert argv.index("-referer") < argv.index("-i")
    assert argv[argv.index("-referer") + 1] == "https://www.skylinewebcams.com/"
    assert argv.index("-user_agent") < argv.index("-i")


async def test_viewers_share_one_still_image(hass):
    """Every dashboard asks every ten seconds; ffmpeg must not run for each."""
    camera = SkylineWebcamsCamera(
        hass=hass, url=UPSTREAM, name="Test Cam", unique_id="test", entry_id="cam1"
    )

    async def take_image(*args, **kwargs):
        await asyncio.sleep(0)
        return b"jpeg"

    with (
        patch.object(camera, "get_fresh_stream_url", AsyncMock(return_value=UPSTREAM)),
        patch(
            "custom_components.skylinewebcams.camera.async_get_image",
            side_effect=take_image,
        ) as get_image,
    ):
        images = await asyncio.gather(
            camera.async_camera_image(),
            camera.async_camera_image(width=320, height=180),
        )
        assert images == [b"jpeg", b"jpeg"]
        assert get_image.call_count == 1

        camera._image_time -= STILL_IMAGE_SECONDS
        await camera.async_camera_image()
        assert get_image.call_count == 2
