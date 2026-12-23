import { LitElement, TemplateResult, html, unsafeCSS } from 'lit';
import { property, state, query } from 'lit/decorators.js';
import Hls from 'hls.js';
import {
  CardSuggestion,
  HassEntity,
  HomeAssistant,
  LovelaceCard,
  LovelaceCardEditor,
  SkylineWebcamsCardConfig,
  LovelaceGridOptions,
} from './types.js';
import { localize } from './localize.js';
import { isPiPSupported, isSkylineCamera, togglePiP, toggleFullscreen, fireEvent } from './utils.js';
import styles from './styles/card.styles.scss';
import './skyline-webcams-card-editor.js';

const ELEMENT_NAME = 'skyline-webcams-card';

// What a card the picker creates starts out with, whether it came from the
// stub or from an entity suggestion. One object so the two cannot drift.
const DEFAULT_CARD_OPTIONS = {
  aspect_ratio: '16/9',
  show_video_controls: true,
} as const;

// Retry backoff, so a stream that keeps failing does not hammer the proxy.
const RESTART_BASE_DELAY_MS = 1000;
const RESTART_MAX_DELAY_MS = 30000;

// States in which Home Assistant strips the attributes of the entity, the proxy
// token included. Without it there is nothing to point the proxy at.
const UNAVAILABLE_STATES = ['unavailable', 'unknown'];

export class SkylineWebcamsCard extends LitElement implements LovelaceCard {
  public static async getConfigElement(): Promise<LovelaceCardEditor> {
    return document.createElement('skyline-webcams-card-editor') as LovelaceCardEditor;
  }

  /**
   * Config the card picker previews with.
   *
   * It used to hand back an empty entity, which setConfig rejected, so the
   * preview in the picker was an error message. Pick a real camera instead:
   * one of this integration's own if there is one, otherwise any camera. On a
   * Home Assistant with no camera at all there is nothing to pick, so the
   * entity stays empty and setConfig renders the hint below rather than
   * throwing - the same error card, otherwise, by a longer route.
   */
  public static getStubConfig(hass?: HomeAssistant, entities?: string[]): Record<string, unknown> {
    const candidates = (entities?.length ? entities : Object.keys(hass?.states ?? {})).filter((entityId) =>
      entityId.startsWith('camera.'),
    );
    return {
      entity: candidates.find((entityId) => isSkylineCamera(hass, entityId)) ?? candidates[0] ?? '',
      ...DEFAULT_CARD_OPTIONS,
    };
  }

  @property({ attribute: false }) public hass!: HomeAssistant;
  @state() private _config!: SkylineWebcamsCardConfig;
  @state() private _error?: string;
  @state() private _loading = false;
  @state() private _streamUrl?: string;
  @state() private _isIntersecting = false;
  @state() private _unavailable = false;
  @state() private _offline = false;

  @query('video') private _videoEl?: HTMLVideoElement;
  @query('.video-container') private _containerEl?: HTMLElement;

  private _hls?: Hls;
  private _restartTimer?: number;
  private _restartAttempts = 0;
  private _visibilityListener?: () => void;
  private _fullscreenListener?: () => void;
  private _intersectionObserver?: IntersectionObserver;

  /**
   * A card without an entity is unfinished, not invalid.
   *
   * Throwing on it made the card picker preview an error message on any Home
   * Assistant with no camera to stub with, because the picker feeds the stub
   * config straight back in here. It renders a hint instead. A missing config
   * object is still a caller bug and still throws.
   */
  public setConfig(config: SkylineWebcamsCardConfig): void {
    if (!config) {
      throw new Error('Please define a camera entity.');
    }
    this._config = config;
  }

  public getCardSize(): number {
    return 4;
  }

  /**
   * Sizing hint for the sections view. A 16/9 video wants the full column
   * width and a height that follows the aspect ratio rather than a fixed
   * number of grid rows.
   */
  public getGridOptions(): LovelaceGridOptions {
    return { columns: 'full', min_columns: 6, rows: 'auto' };
  }

  public connectedCallback(): void {
    super.connectedCallback();

    // Set up IntersectionObserver to pause/resume playback when out of viewport
    if (typeof IntersectionObserver !== 'undefined') {
      this._intersectionObserver = new IntersectionObserver(
        (entries) => {
          const entry = entries[0];
          // Expanded, the video has left the card, which can slide out of view.
          const newIntersecting = entry.isIntersecting || !!this._containerEl?.popover;
          if (this._isIntersecting !== newIntersecting) {
            this._isIntersecting = newIntersecting;
            this._updatePlaybackState();
          }
        },
        { threshold: 0.1 },
      );
      this._intersectionObserver.observe(this);
    } else {
      this._isIntersecting = true;
      this._updatePlaybackState();
    }

    // Set up page visibility listener to refresh stream when tab becomes active
    this._visibilityListener = () => {
      this._updatePlaybackState();
    };
    document.addEventListener('visibilitychange', this._visibilityListener);

    // Set up fullscreen listener to trigger updates and keep UI elements in sync
    this._fullscreenListener = () => {
      this.requestUpdate();
    };
    document.addEventListener('fullscreenchange', this._fullscreenListener);
  }

  public disconnectedCallback(): void {
    super.disconnectedCallback();
    if (this._visibilityListener) {
      document.removeEventListener('visibilitychange', this._visibilityListener);
      this._visibilityListener = undefined;
    }
    if (this._fullscreenListener) {
      document.removeEventListener('fullscreenchange', this._fullscreenListener);
      this._fullscreenListener = undefined;
    }
    if (this._intersectionObserver) {
      this._intersectionObserver.disconnect();
      this._intersectionObserver = undefined;
    }
    // Home Assistant takes the card out of the DOM when the view changes and
    // puts it back when the view returns. The observer then reports the very
    // same value it had before, which is no change and therefore no trigger,
    // and the card would stay on its poster for good. Forget the old value so
    // coming back on screen counts as a change again.
    this._isIntersecting = false;
    this._destroyHls();
  }
  protected shouldUpdate(changedProps: import('lit').PropertyValues): boolean {
    if (
      changedProps.has('_config') ||
      changedProps.has('_error') ||
      changedProps.has('_loading') ||
      changedProps.has('_streamUrl') ||
      changedProps.has('_isIntersecting') ||
      changedProps.has('_unavailable') ||
      changedProps.has('_offline')
    ) {
      return true;
    }

    const oldHass = changedProps.get('hass') as HomeAssistant | undefined;
    if (oldHass && this.hass && this._config?.entity) {
      if (oldHass.states[this._config.entity] !== this.hass.states[this._config.entity]) {
        return true;
      }
      if (oldHass.language !== this.hass.language) {
        return true;
      }
      return false;
    }

    return true;
  }

  protected willUpdate(): void {
    this._syncAvailability();
  }

  protected updated(changedProperties: Map<string | number | symbol, unknown>): void {
    super.updated(changedProperties);

    if (changedProperties.has('_config')) {
      const oldConfig = changedProperties.get('_config') as SkylineWebcamsCardConfig | undefined;
      if (oldConfig?.entity !== this._config?.entity) {
        this._updatePlaybackState();
      }
    }
  }

  private _isUnavailable(stateObj?: HassEntity): boolean {
    return !stateObj || UNAVAILABLE_STATES.includes(stateObj.state);
  }

  /**
   * Whether the webcam is switched off on SkylineWebcams.
   *
   * Its page still answers, so the camera stays available - but there is no
   * stream behind it, and the poster has LIVE printed on it. The integration
   * reads the page and says so in the `offline` attribute.
   */
  private _isOffline(stateObj?: HassEntity): boolean {
    return !this._isUnavailable(stateObj) && stateObj?.attributes.offline === true;
  }

  /**
   * Keeps the card in step with the availability of its camera, and with
   * whether the webcam is broadcasting at all.
   *
   * An unavailable camera has no attributes left, so the card cannot build a
   * proxy URL and used to sit there as a silent black rectangle. An offline
   * webcam has nothing to stream, and the card used to show its LIVE poster as
   * if it were about to play. Say so instead, in both cases, and pick the
   * stream up again by itself once the camera is back.
   */
  private _syncAvailability(): void {
    if (!this.hass || !this._config?.entity) return;

    const stateObj = this.hass.states[this._config.entity];
    const unavailable = this._isUnavailable(stateObj);
    const offline = this._isOffline(stateObj);
    if (unavailable === this._unavailable && offline === this._offline) return;
    const wasBlocked = this._unavailable || this._offline;
    this._unavailable = unavailable;
    this._offline = offline;

    if (unavailable || offline) {
      // Nothing to play and nothing to retry against, so stop rather than let
      // the player run into errors it cannot recover from.
      this._destroyHls();
      this._error = undefined;
    } else if (wasBlocked) {
      // Back again. The delay so far was earned by stream errors, not by this
      // camera being away, so start from the short delay again - otherwise
      // a camera that flapped a few times stays black for the full 30s.
      this._restartAttempts = 0;
      // Go through the same backoff timer the stream errors use, so a camera
      // that flaps does not restart the player on every state change it sends.
      this._scheduleRestart();
    }
  }

  private _updatePlaybackState(): void {
    const shouldPlay = document.visibilityState === 'visible' && this._isIntersecting;
    if (shouldPlay) {
      if (!this._hls && !this._loading && !this._error && !this._offline && this.hass && this._config?.entity) {
        console.debug('skyline-webcams-card: active and in viewport, starting stream');
        this._startStream();
      }
    } else {
      if (this._hls || this._loading) {
        console.debug('skyline-webcams-card: hidden or out of viewport, stopping stream');
        this._destroyHls();
      }
    }
  }

  private _streamSessionId = 0;

  private _destroyHls(): void {
    // Invalidate a start that is still in flight, so it cannot attach a player
    // to a card that was torn down in the meantime.
    this._streamSessionId++;
    this._clearRestartTimer();

    if (this._hls) {
      console.debug('skyline-webcams-card: destroying hls instance');
      this._hls.stopLoad();
      this._hls.detachMedia();
      this._hls.destroy();
      this._hls = undefined;
    }
    if (this._videoEl) {
      this._videoEl.onerror = null;
      this._videoEl.pause();
      this._videoEl.removeAttribute('src');
      this._videoEl.load();
    }
    // Without this a teardown during startup would leave the card marked as
    // loading, and _updatePlaybackState would never start it again.
    this._loading = false;
    this._streamUrl = undefined;
  }

  private async _startStream(): Promise<void> {
    if (!this.hass || !this._config?.entity) return;

    // Tear down first: _destroyHls bumps the session id, so the id taken
    // afterwards is the only one allowed to attach a player.
    this._destroyHls();
    const sessionId = ++this._streamSessionId;

    this._loading = true;
    this._error = undefined;
    this.requestUpdate();

    try {
      console.debug(`skyline-webcams-card: resolving direct stream for ${this._config.entity}`);

      const stateObj = this.hass.states[this._config.entity];
      if (!stateObj) {
        throw new Error(`Entity not found: ${this._config.entity}`);
      }

      if (this._isUnavailable(stateObj)) {
        // proxy_token is gone with the rest of the attributes. Bail out quietly,
        // the availability watcher restarts us when the camera is back.
        console.debug(`skyline-webcams-card: ${this._config.entity} is unavailable, not starting a stream`);
        this._unavailable = true;
        this._loading = false;
        this.requestUpdate();
        return;
      }

      if (this._isOffline(stateObj)) {
        // Nothing is broadcast, so there is nothing for the proxy to fetch.
        // The watcher starts the stream once the webcam is back.
        console.debug(`skyline-webcams-card: ${this._config.entity} is offline, not starting a stream`);
        this._offline = true;
        this._loading = false;
        this.requestUpdate();
        return;
      }

      // The proxy is not routed by entry_id any more: it is served without
      // authentication, and the entry id is no secret. The token is, and it is
      // new after every restart, so it is read fresh on every start.
      const proxyToken = stateObj.attributes.proxy_token as string | undefined;
      if (!proxyToken) {
        console.warn('skyline-webcams-card: proxy_token not found, falling back to camera/stream');
        const result = await this.hass.callWS<{ url: string }>({
          type: 'camera/stream',
          entity_id: this._config.entity,
        });
        if (result && result.url) {
          this._streamUrl = result.url;
        } else {
          throw new Error('No stream URL returned from Home Assistant.');
        }
      } else {
        // Point directly to our internal HLS proxy endpoint
        this._streamUrl = `/api/skylinewebcams_proxy/${encodeURIComponent(proxyToken)}.m3u8?t=${Date.now()}`;
      }

      if (this._streamSessionId !== sessionId) return;

      if (this._streamUrl) {
        this._loading = false;
        this.requestUpdate();

        // Wait for video element to render, then attach Hls
        await this.updateComplete;

        if (this._streamSessionId !== sessionId) return;
        this._initHls();
      } else {
        throw new Error('No stream URL returned.');
      }
    } catch (err) {
      if (this._streamSessionId !== sessionId) return;
      console.error('skyline-webcams-card: failed to start stream', err);
      this._error = (err as Error)?.message || 'Failed to start stream.';
      this._loading = false;
      this.requestUpdate();
    }
  }

  private _initHls(): void {
    const video = this._videoEl;
    const url = this._streamUrl;

    if (!video || !url) {
      console.warn('skyline-webcams-card: video element or stream URL missing, cannot initialize Hls');
      return;
    }

    if (Hls.isSupported()) {
      console.debug('skyline-webcams-card: initializing Hls.js');
      const hls = new Hls({
        maxBufferLength: 30,
        maxMaxBufferLength: 60,
        enableWorker: true,
      });

      this._hls = hls;
      hls.loadSource(url);
      hls.attachMedia(video);

      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        console.debug('skyline-webcams-card: manifest parsed, playing video');
        this._restartAttempts = 0;
        const playPromise = video.play();
        if (playPromise !== undefined) {
          playPromise.catch((err) => {
            if (err.name === 'AbortError') return;
            video.muted = true;
            const retryPromise = video.play();
            if (retryPromise !== undefined) {
              retryPromise.catch((e) => {
                if (e.name === 'AbortError') return;
                console.error('skyline-webcams-card: failed to play even after muting', e);
              });
            }
          });
        }
      });

      hls.on(Hls.Events.ERROR, (event, data) => {
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && data.details === 'bufferStalledError') {
          // Silently ignore buffer stalled errors as they are common and self-recovering
          return;
        }
        console.warn(`skyline-webcams-card: Hls error: ${data.type} - ${data.details}`, data);
        if (data.fatal) {
          switch (data.type) {
            case Hls.ErrorTypes.NETWORK_ERROR:
              console.debug('skyline-webcams-card: fatal network error, attempting to recover');
              // Try to start a fresh stream from HA since the stream worker might have crashed/expired
              this._scheduleRestart();
              break;
            case Hls.ErrorTypes.MEDIA_ERROR:
              console.debug('skyline-webcams-card: fatal media error, attempting recovery');
              hls.recoverMediaError();
              break;
            default:
              console.error('skyline-webcams-card: unrecoverable fatal Hls error, restarting stream');
              this._scheduleRestart();
              break;
          }
        }
      });
    } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
      // Native HLS support (Safari / iOS)
      console.debug('skyline-webcams-card: using native HLS support');
      video.src = url;
      video.addEventListener('loadedmetadata', () => {
        const playPromise = video.play();
        if (playPromise !== undefined) {
          playPromise.catch((err) => {
            console.warn('skyline-webcams-card: native autoplay prevented, video muted', err);
            video.muted = true;
            const retryPromise = video.play();
            if (retryPromise !== undefined) {
              retryPromise.catch((e) => console.error('skyline-webcams-card: native play failed', e));
            }
          });
        }
      });

      video.onerror = () => {
        console.warn('skyline-webcams-card: native video error, reloading stream');
        this._scheduleRestart();
      };
    } else {
      this._error = 'HLS streaming is not supported by your browser.';
      this.requestUpdate();
    }
  }

  /**
   * Retries the stream after a growing delay.
   *
   * A stream that keeps failing used to be retried without any pause, which
   * hammered the proxy and, through it, skylinewebcams.com.
   */
  private _scheduleRestart(): void {
    if (this._restartTimer !== undefined) return;

    const delay = Math.min(RESTART_BASE_DELAY_MS * 2 ** this._restartAttempts, RESTART_MAX_DELAY_MS);
    this._restartAttempts++;

    this._restartTimer = window.setTimeout(() => {
      this._restartTimer = undefined;
      // The same gate every other start passes through. A card that is hidden,
      // scrolled out of view or whose camera is unavailable must not open a
      // stream nobody is watching - whatever brings it back (visibility,
      // intersection, the entity returning) starts it then.
      if (this._unavailable || this._offline || document.visibilityState !== 'visible' || !this._isIntersecting) {
        return;
      }
      this._startStream();
    }, delay);
  }

  private _clearRestartTimer(): void {
    if (this._restartTimer !== undefined) {
      clearTimeout(this._restartTimer);
      this._restartTimer = undefined;
    }
  }

  private _handleRetry(): void {
    this._restartAttempts = 0;
    this._error = undefined;
    this._startStream();
  }

  private _handleMoreInfo(): void {
    if (this._config?.entity) {
      fireEvent(this, 'hass-more-info', { entityId: this._config.entity });
    }
  }

  private _togglePlay(e: Event): void {
    e.stopPropagation();
    const video = this._videoEl;
    if (!video) return;

    if (video.paused) {
      if (this._hls) {
        this._hls.startLoad();
      }
      const playPromise = video.play();
      if (playPromise !== undefined) {
        playPromise.catch((err) => {
          if (err.name === 'AbortError') return;
          console.error('skyline-webcams-card: failed to play video', err);
        });
      }
    } else {
      video.pause();
      if (this._hls) {
        this._hls.stopLoad();
      }
    }
  }

  private async _togglePiP(e: Event): Promise<void> {
    e.stopPropagation();
    await togglePiP(this._videoEl);
  }

  private async _toggleFullscreen(e: Event): Promise<void> {
    e.stopPropagation();
    await toggleFullscreen(this._containerEl);
  }

  private get _isFullscreen(): boolean {
    return !!(document.fullscreenElement || this._containerEl?.popover);
  }

  // Escape closes the popover without the button.
  private _handlePopoverToggle(e: ToggleEvent): void {
    if (e.newState === 'closed') (e.currentTarget as HTMLElement).popover = null;
    this.requestUpdate();
  }

  protected render(): TemplateResult | void {
    if (!this.hass || !this._config) return html``;

    const entityId = this._config.entity;

    if (!entityId) {
      return html`
        <ha-card>
          <div class="card-content no-entity-hint">${localize(this.hass, 'card.no_entity')}</div>
        </ha-card>
      `;
    }

    const stateObj = this.hass.states[entityId];

    if (!stateObj) {
      const errorTitle = this._config.title || localize(this.hass, 'card.default_title');
      return html`
        <ha-card>
          ${
            errorTitle
              ? html`
                  <h1 class="card-header" @click=${this._handleMoreInfo} title="Open entity">
                    <div class="name" dir="ltr">${errorTitle}</div>
                  </h1>
                `
              : ''
          }
          <div class="card-content error-container">
            ${localize(this.hass, 'card.entity_not_found', { entity: entityId })}
          </div>
        </ha-card>
      `;
    }

    const title = this._config.title || stateObj.attributes.friendly_name || localize(this.hass, 'card.default_title');
    const description = stateObj.attributes.description || '';
    const country = stateObj.attributes.country || '';
    const region = stateObj.attributes.region || '';
    const place = stateObj.attributes.place || '';

    // Construct location text
    const locationParts = [place, region, country].filter((p) => !!p);

    // Every text the card can put around the video, after the show_* options
    // have had their say. Worked out before the template rather than inside it
    // because the layout depends on whether any of them survived: a card down
    // to the video alone drops its padding and lets the stream reach the
    // edges, the way picture-entity shows a camera. Computing them twice - once
    // to render, once to decide - is how those two answers drift apart.
    const showTitle = this._config.show_title !== false;
    const titleInHeader = showTitle && !!this._config.title;
    const titleUnderVideo = showTitle && !this._config.title ? title : '';
    const locationText = this._config.show_location !== false ? locationParts.join(', ') : '';
    const descriptionText = this._config.show_description !== false && description !== title ? description : '';
    const linkHref = this._config.show_link ? stateObj.attributes.source || '' : '';
    const hasInfo = !!(titleUnderVideo || locationText || descriptionText || linkHref);
    const bare = !titleInHeader && !hasInfo;
    // Bound as a property, not as the attribute. The `muted` attribute only
    // seeds the property when the parser creates the element; Lit sets it on a
    // clone afterwards, where it changes nothing - the stream played with sound
    // although the template said muted.
    const muted = this._config.muted === true;

    return html`
      <ha-card class=${bare ? 'bare' : ''}>
        ${
          titleInHeader
            ? html`
                <h1 class="card-header" @click=${this._handleMoreInfo} title="Open entity">
                  <div class="name" dir="ltr">${title}</div>
                </h1>
              `
            : ''
        }
        <div class="card-content">
          <div
            class="video-container ${this._offline ? 'offline' : ''}"
            style="aspect-ratio: ${this._config.aspect_ratio || '16/9'};"
            @toggle=${this._handlePopoverToggle}
          >
            ${
              this._offline
                ? html`
                    <div class="overlay offline-overlay" role="status">
                      <ha-icon icon="mdi:webcam-off"></ha-icon>
                      <p class="offline-title">${localize(this.hass, 'card.webcam_offline')}</p>
                      <p class="offline-msg">${localize(this.hass, 'card.webcam_offline_detail')}</p>
                    </div>
                  `
                : ''
            }
            ${
              this._unavailable
                ? html`
                    <div class="overlay unavailable-overlay">
                      <ha-icon icon="mdi:video-off"></ha-icon>
                      <p class="unavailable-msg">${localize(this.hass, 'card.entity_unavailable')}</p>
                    </div>
                  `
                : ''
            }
            ${
              this._error
                ? html`
                    <div class="overlay error-overlay">
                      <p class="error-msg">${this._error}</p>
                      <button class="retry-btn" @click=${this._handleRetry}>
                        ${localize(this.hass, 'card.retry')}
                      </button>
                    </div>
                  `
                : ''
            }
            ${
              this._loading
                ? html`
                    <div class="overlay loading-overlay">
                      <div class="spinner"></div>
                    </div>
                  `
                : ''
            }

            <video
              playsinline
              autoplay
              preload="auto"
              .muted=${muted}
              poster=${stateObj.attributes.poster || stateObj.attributes.entity_picture || ''}
              @play=${() => this.requestUpdate()}
              @pause=${() => this.requestUpdate()}
            ></video>

            ${
              this._config.show_video_controls !== false && !this._offline
                ? html`
                    <div class="video-controls" @click=${(e: Event) => e.stopPropagation()}>
                      <button
                        class="control-btn"
                        @click=${this._togglePlay}
                        aria-label="${
                          this._videoEl?.paused ? localize(this.hass, 'card.play') : localize(this.hass, 'card.pause')
                        }"
                        title="${
                          this._videoEl?.paused ? localize(this.hass, 'card.play') : localize(this.hass, 'card.pause')
                        }"
                      >
                        <ha-icon icon="${this._videoEl?.paused ? 'mdi:play' : 'mdi:pause'}"></ha-icon>
                      </button>
                      <div class="spacer"></div>
                      ${
                        isPiPSupported()
                          ? html`
                              <button
                                class="control-btn"
                                @click=${this._togglePiP}
                                aria-label="${localize(this.hass, 'card.picture_in_picture')}"
                                title="${localize(this.hass, 'card.picture_in_picture')}"
                              >
                                <ha-icon icon="mdi:picture-in-picture-bottom-right"></ha-icon>
                              </button>
                            `
                          : ''
                      }
                      <button
                        class="control-btn"
                        @click=${this._toggleFullscreen}
                        aria-label="${
                          this._isFullscreen
                            ? localize(this.hass, 'card.exit_fullscreen')
                            : localize(this.hass, 'card.fullscreen')
                        }"
                        title="${
                          this._isFullscreen
                            ? localize(this.hass, 'card.exit_fullscreen')
                            : localize(this.hass, 'card.fullscreen')
                        }"
                      >
                        <ha-icon icon="${this._isFullscreen ? 'mdi:fullscreen-exit' : 'mdi:fullscreen'}"></ha-icon>
                      </button>
                    </div>
                  `
                : ''
            }
          </div>

          ${
            !hasInfo
              ? ''
              : html`<div class="webcam-info">
                  ${
                    titleUnderVideo
                      ? html`<h2 class="webcam-title" @click=${this._handleMoreInfo} title="Open entity">
                          ${titleUnderVideo}
                        </h2>`
                      : ''
                  }
                  ${
                    locationText
                      ? html`<p class="webcam-location"><ha-icon icon="mdi:map-marker"></ha-icon> ${locationText}</p>`
                      : ''
                  }
                  ${descriptionText ? html`<p class="webcam-description">${descriptionText}</p>` : ''}
                  ${
                    linkHref
                      ? html`
                          <a
                            href="${stateObj.attributes.source}"
                            target="_blank"
                            rel="noopener noreferrer"
                            class="webcam-source-link"
                            @click=${(e: Event) => e.stopPropagation()}
                          >
                            <ha-icon icon="mdi:open-in-new"></ha-icon>
                            ${localize(this.hass, 'card.view_on_skylinewebcams')}
                          </a>
                        `
                      : ''
                  }
                </div>`
          }
        </div>
      </ha-card>
    `;
  }

  static get styles() {
    return [unsafeCSS(styles)];
  }
}

if (!customElements.get(ELEMENT_NAME)) {
  customElements.define(ELEMENT_NAME, SkylineWebcamsCard);
}

/**
 * What the picker offers when somebody picks one of our cameras.
 *
 * Home Assistant builds the "Suggestions" panel from its own providers plus
 * every custom card that declares this hook, and it declares none on a card's
 * behalf - so without it the card is only ever reachable through "Browse all
 * cards", and a SkylineWebcams camera is offered a `picture-entity` instead,
 * which shows a still image rather than the stream the card is for.
 *
 * Only our own cameras: the card speaks HLS to SkylineWebcams and has nothing
 * to offer a doorbell, so suggesting it for every `camera.` entity in the
 * house would be noise in a panel whose value is that it is short.
 */
const getEntitySuggestion = (hass: HomeAssistant, entityId: string): CardSuggestion | null => {
  if (!isSkylineCamera(hass, entityId)) return null;
  return {
    config: {
      type: `custom:${ELEMENT_NAME}`,
      entity: entityId,
      ...DEFAULT_CARD_OPTIONS,
    },
  };
};

// Register custom card in Home Assistant picker
window.customCards = window.customCards || [];
if (!window.customCards.some((card) => card.type === ELEMENT_NAME)) {
  window.customCards.push({
    type: ELEMENT_NAME,
    name: 'Skyline Webcams Card',
    description:
      'A dedicated Lovelace card for Skyline Webcams supporting robust HLS streaming and automatic reconnection.',
    preview: true,
    documentationURL: 'https://github.com/timmaurice/skyline-webcams',
    getEntitySuggestion,
  });
}
