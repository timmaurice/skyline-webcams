"""Constants for the SkylineWebcams integration."""

DOMAIN = "skylinewebcams"
CONF_URL = "url"

# What every request to the site is sent with: pages, stream and ffmpeg.
USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
)
REFERER = "https://www.skylinewebcams.com/"

# The only host, with its subdomains, that is ever fetched for a user or a page.
ALLOWED_HOST = "skylinewebcams.com"

# How long to wait before looking at the page of a webcam that is offline again.
# An offline webcam is not an outage to recover from in seconds: it is switched
# off on the site's side, and it usually stays that way for hours. Looking every
# few minutes would only scrape a page that keeps saying the same thing.
OFFLINE_RETRY_SECONDS = 15 * 60
