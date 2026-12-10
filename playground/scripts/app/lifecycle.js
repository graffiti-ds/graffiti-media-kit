/*------------------------------------------------------------
 *  Graffiti.MediaKit Playground
 *------------------------------------------------------------*/

/**
 * Manages application generations, resource release and browser page lifecycle.
 *
 * The generation is an application-wide invalidation marker, not a media session ID.
 * Feature modules capture it before asynchronous work and ignore results from older generations.
 *
 * @param {import("../../types.js").LifecycleContext} options - The application lifecycle services.
 */
export function createLifecycle({ modules, log, report, status, updateControls, getDevices }) {
  let cleaning = false;
  let generation = 0;

  /**
   * Releases resources owned by all registered demonstration modules.
   *
   * Invalidates pending asynchronous operations, cancels active sessions, releases media
   * streams and clears presentation resources such as object URLs and waveform data.
   *
   * Cleanup is initiated synchronously for every module before awaiting their completion.
   * This is particularly important during pagehide, when the browser may suspend or discard
   * the page before asynchronous work finishes.
   *
   * Promise.allSettled() ensures that a failure in one module does not prevent other modules
   * from completing their cleanup. Individual failures are recorded and reported separately.
   *
   * The controllers remain available for subsequent sessions. Control availability is restored
   * when cleanup settles, regardless of whether all resource release operations succeeded.
   *
   * @returns {Promise<void>} Resolves after all module cleanup operations have settled
   *   and control availability has been restored.
   */
  async function cleanup() {
    // Ignore overlapping cleanup requests.
    if (cleaning) return;

    cleaning = true;

    // Invalidate operations belonging to the previous application generation.
    generation++;

    log.add("playground", "cleanup-start");
    updateControls();

    try {
      // Initiate every module's cleanup synchronously, including during pagehide.
      // Normalize synchronous exceptions to rejected promises so all modules participate.
      const outcomes = await Promise.allSettled(
        modules.map((module) => {
          try {
            return module.cleanup();
          } catch (error) {
            return Promise.reject(error);
          }
        })
      );

      // Report each cleanup failure independently without interrupting the remaining
      // diagnostic processing.
      for (const outcome of outcomes)
        if (outcome.status === "rejected") {
          log.error("playground", outcome.reason);
          report(outcome.reason);
        }

      // Confirm successful resource release only when every module completed its cleanup.
      if (outcomes.every((outcome) => outcome.status === "fulfilled")) {
        status("Resources released.");
        log.add("playground", "cleanup-end");
      }
    } finally {
      // Restore interaction even when one or more resource release operations failed.
      cleaning = false;
      updateControls();
    }
  }

  /**
   * Initializes passive observation and registers page lifecycle listeners once.
   *
   * A page restored from the back-forward cache reuses the existing modules and listeners;
   * only device observation and environment information need to be refreshed.
   *
   * @param {Window} page - The window providing page lifecycle events.
   */
  function start(page) {
    const devices = getDevices();
    const refresh = () =>
      devices.refreshDevices().catch((error) => {
        log.error("devices", error);
        report(error);
      });

    // Stop device observation and initiate media resource release when leaving the page.
    // The browser does not wait for asynchronous cleanup promises during page navigation.
    page.addEventListener("pagehide", () => {
      devices.stopObserving();
      void cleanup();
    });

    // Restore device observation when the browser restores the existing page from its
    // back-forward cache. A normal page load is handled by the initialization below.
    page.addEventListener("pageshow", (event) => {
      if (!event.persisted) return;

      log.add("playground", "page-restored");

      devices.startObserving();

      // Refresh permission and device information because the environment may have
      // changed while the page was suspended.
      refresh();
    });

    // Initialize capability presentation and device observation without acquiring media
    // resources or invoking experimental speech language availability APIs.
    devices.showCapabilities();
    devices.startObserving();

    updateControls();

    // Populate permission information and device selectors asynchronously.
    // Initialization remains usable if device discovery fails.
    refresh();

    // Record completion of synchronous playground initialization. Asynchronous device
    // discovery may still be pending.
    log.add("playground", "ready");
  }

  return {
    get cleaning() {
      return cleaning;
    },
    get generation() {
      return generation;
    },
    cleanup,
    start
  };
}
