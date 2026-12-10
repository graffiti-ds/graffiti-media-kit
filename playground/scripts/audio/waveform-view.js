/*------------------------------------------------------------
 *  Graffiti.MediaKit Playground
 *------------------------------------------------------------*/

/**
 * Renders peak samples on a responsive, device-pixel-aware canvas.
 *
 * The two playground views live for the lifetime of the page, including back-forward
 * cache restoration. Clearing a view releases its sample reference, while resize and
 * color-scheme observation remain available for the next recording or monitoring session.
 * The canvas aspect ratio is defined in CSS independently of its backing-store size.
 *
 * @param {HTMLCanvasElement} canvas - The waveform canvas.
 * @param {Window} [page=window] - The window providing display and resize information.
 */
export function createWaveformView(canvas, page = window) {
  const context = canvas.getContext("2d");
  /** @type {readonly number[]} */
  let peaks = [];
  let width = canvas.clientWidth ?? canvas.width;
  let height = canvas.clientHeight ?? canvas.height;

  /**
   * Redraws the latest samples at the current display resolution.
   *
   * Sample values are normalized peaks; the view scales each bar to its available height.
   * The CSS box determines layout while the canvas backing store determines pixel detail.
   */
  function render() {
    // Hidden canvases will be redrawn when they become visible. Do not allocate a
    // backing store for a zero-sized layout.
    if (!context) return;
    if (width <= 0 || height <= 0) {
      // A hidden recorded preview can still contain pixels from the previous recording.
      if (!peaks.length) context.clearRect(0, 0, canvas.width, canvas.height);
      return;
    }

    const ratio = page.devicePixelRatio || 1;
    const pixelWidth = Math.max(1, Math.round(width * ratio));
    const pixelHeight = Math.max(1, Math.round(height * ratio));
    if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
    if (canvas.height !== pixelHeight) canvas.height = pixelHeight;

    context.clearRect(0, 0, pixelWidth, pixelHeight);
    context.fillStyle = getComputedStyle(canvas).color;

    const step = pixelWidth / (peaks.length || 1);
    const padding = 4 * ratio;
    peaks.forEach((value, i) => {
      const barHeight = Math.min(pixelHeight, Math.max(ratio, value * (pixelHeight - padding)));
      context.fillRect(i * step + step * 0.1, (pixelHeight - barHeight) / 2, step * 0.8, barHeight);
    });
  }

  // ResizeObserver measures the CSS content box without forcing layout for each sample.
  // Use window resize as a fallback and to handle device-pixel-ratio changes.
  const observesSize = typeof ResizeObserver === "function";
  if (observesSize) {
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      width = entry.contentRect.width;
      height = entry.contentRect.height;
      render();
    });
    observer.observe(canvas);
  }

  /** Reads the current layout size for the resize fallback. */
  function updateSize() {
    width = canvas.clientWidth ?? width;
    height = canvas.clientHeight ?? height;
  }

  page.addEventListener("resize", () => {
    updateSize();
    render();
  });

  page.matchMedia?.("(prefers-color-scheme: dark)").addEventListener?.("change", render);

  // Moving between displays or changing browser zoom can change DPR independently of
  // CSS size. Re-arm the resolution query whenever the previous resolution stops matching.
  function observeResolution() {
    const query = page.matchMedia?.(`(resolution: ${page.devicePixelRatio || 1}dppx)`);
    query?.addEventListener?.(
      "change",
      () => {
        render();
        observeResolution();
      },
      { once: true }
    );
  }
  observeResolution();

  return {
    /**
     * Replaces the displayed peak sequence and redraws the canvas.
     *
     * @param {readonly number[]} [values] - Normalized peaks; omitted to clear the view.
     *   The view retains the supplied sequence rather than copying it.
     */
    setPeaks(values = []) {
      peaks = values;
      // Without ResizeObserver a previously hidden preview may have become visible
      // without a window resize. Refresh its dimensions when new samples arrive.
      if (!observesSize) updateSize();
      render();
    }
  };
}
