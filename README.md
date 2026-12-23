# SkylineWebcams for Home Assistant

[![Marketplace / HACS](https://img.shields.io/badge/Marketplace%20%2F%20HACS-Default-41BDF5.svg?style=flat-square)](https://hacs.xyz/docs/marketplace/)
![GitHub release (latest by date)](https://img.shields.io/github/v/release/timmaurice/skyline-webcams?style=flat-square)
[![GH-downloads](https://img.shields.io/github/downloads/timmaurice/skyline-webcams/total?style=flat-square)](https://github.com/timmaurice/skyline-webcams/releases)
[![GH-last-commit](https://img.shields.io/github/last-commit/timmaurice/skyline-webcams.svg?style=flat-square)](https://github.com/timmaurice/skyline-webcams/commits/master)
[![GH-code-size](https://img.shields.io/github/languages/code-size/timmaurice/skyline-webcams.svg?style=flat-square)](https://github.com/timmaurice/skyline-webcams)
![GitHub](https://img.shields.io/github/license/timmaurice/skyline-webcams?style=flat-square)

View [SkylineWebcams](https://www.skylinewebcams.com/) streams as native camera entities in Home Assistant.

<img src="https://cdn.brandfetch.io/id2mczdJ_1/w/1500/h/500/idVkBsrVjZ.jpeg?c=1bxid64Mup7aczewSAYMX&t=1764739803892" title="+5000 Live Cams">

## Features

- **Webcam Discovery**: Browse and find webcams by continent, country, and location.
- **Dynamic Stream Extraction**: Automatically finds the current live stream URL.
- **Token Management**: Handles authentication tokens for streams.
- **Two Playback Paths**: The bundled Lovelace card plays the stream itself through the integration's own HLS proxy; everything else in Home Assistant (`more-info`, snapshots, `camera.record`) goes through the `stream` and `ffmpeg` components, which are handed the same proxy URL. The proxy runs without login, because neither the stream worker nor Safari's native player can send one; each camera's proxy URL carries a random token instead, which only a logged-in user can read off the camera's state and which changes on every restart.

## Installation

<!-- ha-marketplace:exclude-start -->

### Marketplace or HACS (Recommended)

This integration is in the default catalog. From Home Assistant 2026.11, find it under **Settings** → **Marketplace**; on earlier versions, in the [Home Assistant Community Store (HACS)](https://hacs.xyz/). The button opens it in whichever of the two your Home Assistant has:

<a href="https://my.home-assistant.io/redirect/hacs_repository/?owner=timmaurice&repository=skyline-webcams&category=integration" target="_blank" rel="noreferrer noopener"><img src="https://my.home-assistant.io/badges/hacs_repository.svg" alt="Open this repository in the Marketplace or HACS of your Home Assistant instance." /></a>

<!-- ha-marketplace:exclude-end -->

After installing from HACS, restart Home Assistant. The Marketplace sets up a new integration without a restart.

<!-- ha-marketplace:exclude-start -->

<details>
<summary>Manual Installation</summary>

1.  Download the `custom_components/skylinewebcams` folder.
2.  Copy it to your Home Assistant `config/custom_components/` directory.
3.  Restart Home Assistant.

</details>

<!-- ha-marketplace:exclude-end -->

<!-- ha-marketplace:exclude-start -->

### Docker (Development & Testing)

For a quick trial or development, a Docker environment is provided.

1.  Clone this repository.
2.  Run `docker compose up`.
3.  Access Home Assistant at [http://localhost:8131](http://localhost:8131) (the compose file maps container port 8123 to 8131).

The Docker environment comes **pre-configured** with five live webcams (Neuschwanstein Castle, Tsavo East, Venice, Rome and Shanghai) and a dashboard that shows both the standard camera card and the bundled custom card, so you can see it in action immediately.

### End-to-end tests

The Playwright suite drives a real Home Assistant from this repository's `docker-compose.yml`. From a fresh clone:

```bash
npm ci
npx playwright install --with-deps chromium
npm run test:e2e
```

The run builds nothing itself (the card bundle is committed; run `npm run build` after editing `frontend/`), starts the compose container if it is not running, and onboards a brand-new instance through the API (user `admin`, password `password`). The specs use synthetic camera states, so they do not need skylinewebcams.com. Stop the container afterwards with `docker compose stop`.

<!-- ha-marketplace:exclude-end -->

## Configuration

### UI (Recommended)

1.  Go to **Settings** > **Devices & Services** > **Integrations**.
2.  Click **Add Integration**.
3.  Search for **SkylineWebcams**.
4.  You have two options: **Browse** or **Manual URL**.

#### Browse

1.  Select **Browse**.
2.  Choose your preferred language.
3.  Select a continent.
4.  Select a country.
5.  Browse through the locations and select a webcam.

#### Manual URL

1.  Select **Manual URL**.
2.  Enter the full URL of the webcam you want to add.
    - Example: `https://www.skylinewebcams.com/en/webcam/deutschland/bayern/schwangau/schloss-neuschwanstein.html`

#### Reconfigure

When a webcam's page moves, or you want the page in another language, point the existing entry at the new URL instead of deleting it: on the integration's page, open the entry's menu (**⋮**) and pick **Reconfigure**, then enter the new URL.

- The camera keeps its entity ID, its history and its device, so dashboards and automations that use it keep working.
- The new URL is checked like one entered under **Manual URL**. A URL another entry already watches is refused; the entry's own URL, in any spelling, is accepted.
- The entry keeps a title you gave it. A title the integration chose, the heading of the webcam's page, becomes the heading of the new page. If the old page can no longer be reached, the title is kept.

Cameras configured in YAML have no entry to reconfigure: change their `url` in `configuration.yaml`.

### YAML

You can also configure cameras directly in your `configuration.yaml`:

```yaml
camera:
  - platform: skylinewebcams
    name: 'Schwangau - Neuschwanstein Castle'
    url: 'https://www.skylinewebcams.com/en/webcam/deutschland/bayern/schwangau/schloss-neuschwanstein.html'

  - platform: skylinewebcams
    name: 'New York - Times Square'
    url: 'https://www.skylinewebcams.com/en/webcam/united-states/new-york/new-york/times-square.html'

  - platform: skylinewebcams
    name: 'Venice - St Mark Square'
    url: 'https://www.skylinewebcams.com/en/webcam/italia/veneto/venezia/piazza-san-marco.html'

  - platform: skylinewebcams
    name: 'Rome - Pantheon'
    url: 'https://www.skylinewebcams.com/en/webcam/italia/lazio/roma/pantheon.html'
```

### With SSL enabled

If Home Assistant serves HTTPS itself (an `ssl_certificate` in its HTTP settings), set an internal URL under **Settings → System → Network → Home Assistant URL**. Without one, the integration reaches its own stream proxy at `https://127.0.0.1:<port>`. HLS still plays, but WebRTC (go2rtc) rejects the certificate because it is not issued for `127.0.0.1`, so camera views fall back to the HLS player. Home Assistant raises a repair for SSL without a configured URL as well.

## Created Sensors

| Sensor          | Description              | Attributes    | Example Value                                                                                          |
| :-------------- | :----------------------- | :------------ | :----------------------------------------------------------------------------------------------------- |
| `camera`        | The main camera entity   | `description` | Panoramic view of Schwangau, the Neuschwanstein and the Hohenschwangau Castles                         |
|                 |                          | `country`     | Germany                                                                                                |
|                 |                          | `region`      | Bavaria                                                                                                |
|                 |                          | `place`       | Schwangau                                                                                              |
|                 |                          | `source`      | `https://www.skylinewebcams.com/..`                                                                    |
|                 |                          | `poster`      | `https://static.skylinewebcams.com/..jpg` (still image from the webcam page)                           |
|                 |                          | `entry_id`    | `1a2b3c..` (the camera's config entry)                                                                 |
|                 |                          | `proxy_token` | random, new on every restart (what the bundled card opens the HLS proxy with; not recorded in history) |
|                 |                          | `offline`     | `false`, or `true` while the webcam is switched off on SkylineWebcams                                  |
| `binary_sensor` | Online (UI entries only) |               | `on` while the webcam broadcasts, `off` while it is offline                                            |

A camera added through the UI also gets a device of its own, a service named after the entry, and the camera takes its name from it: renaming the device renames the camera, while its entity ID stays. Cameras from YAML have no device, Home Assistant only gives devices to UI entries.

For a camera that does not play, **Download diagnostics** on its entry reports whether it holds a stream URL, how old that is, whether the webcam is offline and where the retry backoff stands. The stream token, the proxy token and the entry ID are redacted wherever the integration reports them. Home Assistant itself names the file after the entry and lists the entry's setup time under its ID. The entry ID no longer opens the stream proxy, but if you would rather not publish it, rename the file and remove that `setup_times` line before attaching it to a public issue.

### Offline webcams

SkylineWebcams switches webcams off now and then. Their page still answers, with a dimmed picture and **OFFLINE** where the player would be, so the camera stays available: its state is `idle` instead of `streaming`, and its `offline` attribute is `true`. While a webcam is offline the integration looks at its page again every 15 minutes, and picks the stream up as soon as it is back. A page that cannot be loaded at all is a different matter. A camera that is already playing keeps its stream through a failed load, and the integration tries the page again on its own after a few seconds, then at growing intervals of up to five minutes, or every 15 minutes once the page has answered 404 three times in a row because the webcam was taken off the site. The camera becomes unavailable once three loads in a row have failed, when the stream it holds stops working while the page is down, or straight away when it has no stream yet, and comes back by itself as soon as the page loads again.

A camera added through the UI also gets an **Online** binary sensor (device class connectivity) on its device: `on` while the webcam broadcasts, `off` while it is offline, unknown until its page has been read and unavailable while the camera is. Cameras from YAML have no device and so no sensor, but carry the `offline` attribute all the same. To hear when a favourite webcam is back, trigger an automation on its Online sensor turning `on` and send yourself a notification.

### Lovelace Card

This integration includes a dedicated custom Lovelace card: `custom:skyline-webcams-card`.

<img src="https://raw.githubusercontent.com/timmaurice/skyline-webcams/main/image.png" alt="Card Screenshot" width="400" />

#### Card Features

- **Offline Notice**: When the webcam is offline on SkylineWebcams, the card does not try to play it. It shows the poster dimmed with "Webcam offline" across it, keeps the title, location, description and link, and starts the stream by itself once the webcam is back.
- **Overlay Controls**: Interactive control bar (Play/Pause, Picture-in-Picture, Fullscreen) that fades in smoothly on hover.
- **Viewport Pausing (IntersectionObserver)**: Automatically pauses playback and detaches Hls.js when the card is scrolled out of the viewport or the tab is hidden, optimizing network usage and CPU.
- **Backend LRU Chunk Cache**: The backend proxy keeps the last eight `.ts` video chunks in an LRU cache on the event loop, speeding up card startup and reducing upstream requests when several views play the same camera. The cache is emptied a minute after the last viewer has gone.
- **Shared Still Images**: A still image is taken from the stream at most every 30 seconds per camera and shared by everyone who asks, so a picture card or a snapshot can be up to 30 seconds old.

#### Card Configuration

| Name                  | Type    | Default      | Description                                                                  |
| :-------------------- | :------ | :----------- | :--------------------------------------------------------------------------- |
| `type`                | string  | **Required** | `custom:skyline-webcams-card`                                                |
| `entity`              | string  | **Required** | The camera entity (e.g., `camera.live_cam_schwangau_neuschwanstein_castle`)  |
| `title`               | string  | `(none)`     | Custom title for the card (falls back to entity friendly name if omitted)    |
| `aspect_ratio`        | string  | `16/9`       | Aspect ratio of the video player container (e.g., `16/9`, `4/3`)             |
| `show_title`          | boolean | `true`       | Show the name, whether it sits in the card header or under the video         |
| `show_location`       | boolean | `true`       | Show the place, region and country line                                      |
| `show_description`    | boolean | `true`       | Show the webcam's description                                                |
| `show_link`           | boolean | `false`      | Show a direct link to the original webcam page on SkylineWebcams             |
| `show_video_controls` | boolean | `true`       | Show the video overlay controls (Play/Pause, Picture-in-Picture, Fullscreen) |
| `muted`               | boolean | `false`      | Play the stream without sound, for webcams that broadcast audio              |

#### Example YAML

```yaml
type: custom:skyline-webcams-card
entity: camera.live_cam_schwangau_neuschwanstein_castle
aspect_ratio: 16/9
show_link: true
```

#### Just the stream

Switching off everything the card writes around the video leaves it with nothing
to frame, so it drops its padding and lets the picture reach the card's edges —
the way Home Assistant's own `picture-entity` shows a camera:

```yaml
type: custom:skyline-webcams-card
entity: camera.live_cam_schwangau_neuschwanstein_castle
show_title: false
show_location: false
show_description: false
```

Nothing to turn on for that: it follows from there being no text left. A card
that still shows one line — a title, the link, anything — keeps its padding. The
same happens by itself for a webcam that carries no description or location and
whose name is switched off. The video controls stay either way; they sit on the
picture rather than beside it, and `show_video_controls: false` removes them.

<details>
<summary>Alternative Generic Card configuration</summary>

<img src="https://raw.githubusercontent.com/timmaurice/skyline-webcams/main/image-generic.png" alt="Card Screenshot Generic" width="400" />

If you prefer not to use the custom card, you can combine Home Assistant's built-in `picture-entity` and `markdown` cards:

```yaml
type: picture-entity
entity: camera.live_cam_schwangau_neuschwanstein_castle
camera_image: camera.live_cam_schwangau_neuschwanstein_castle
camera_view: live
fit_mode: contain
show_name: false
show_state: false

type: markdown
content: >-
  ## 📍 **{{ state_attr('camera.live_cam_schwangau_neuschwanstein_castle', 'friendly_name') }}**

  _{{ state_attr('camera.live_cam_schwangau_neuschwanstein_castle', 'description') }}_

  **🌍 Country:** {{ state_attr('camera.live_cam_schwangau_neuschwanstein_castle', 'country') }}

  **📌 Region:** {{ state_attr('camera.live_cam_schwangau_neuschwanstein_castle', 'region') }}

  **📍 Place:** {{ state_attr('camera.live_cam_schwangau_neuschwanstein_castle', 'place') }}

  [🔗 View live webcam]({{ state_attr('camera.live_cam_schwangau_neuschwanstein_castle', 'source') }})
text_only: true
```

> [!WARNING]
> **Known issue:** with `camera_view: live` the picture-entity card plays the
> stream on a fresh page load, but it stays on a still frame after you leave the
> dashboard view and come back to it. Only reloading the page brings the stream
> back. The playback lives in Home Assistant's own card, so this is not
> something the integration can influence.
>
> The custom card above does not have this problem: it notices when it returns
> to a visible view and starts the stream again on its own. If you switch
> between dashboard views, use `custom:skyline-webcams-card`.

</details>

## Contributions

Contributions are welcome! If you find a bug or have a feature request, please open an issue on the GitHub repository.

## Disclaimer

This integration is not affiliated with or endorsed by SkylineWebcams. It is a community project.

For further assistance or to [report issues](https://github.com/timmaurice/skyline-webcams/issues), please visit the [GitHub repository](https://github.com/timmaurice/skyline-webcams).

## ☕ Support My Work

[<img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" height="30" />](https://www.buymeacoffee.com/timmaurice)
