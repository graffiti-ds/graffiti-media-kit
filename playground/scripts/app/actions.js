/*------------------------------------------------------------
 *  Graffiti.MediaKit Playground
 *------------------------------------------------------------*/

/**
 * Creates an action registrar bound to the application lifecycle and controls.
 *
 * Feature modules supply their own handlers while this registrar enforces shared restrictions,
 * preserves user activation and routes failures to the diagnostic and status services.
 *
 * @param {import("../../types.js").ActionContext} options - The action execution services.
 * @returns {import("../../types.js").ActionRegistrar} Registers a handler for a button ID.
 */
export function createActions({ $, controls, lifecycle, log, report }) {
  /**
   * Registers a playground action with centralized execution and error handling.
   *
   * Supports synchronous and asynchronous action handlers. Each invocation is recorded
   * in the diagnostic history, and control availability is refreshed after completion
   * or failure.
   *
   * Handlers are invoked synchronously within the click event to preserve transient user
   * activation required by native file pickers and certain browser media APIs.
   *
   * The application generation is captured before execution. Failures from operations
   * invalidated by subsequent cleanup are ignored, except for failures of cleanup itself.
   *
   * @param {string} id - The identifier of the element triggering the action.
   * @param {() => unknown} fn - The action handler.
   * @param {import("../../types.js").ActionPolicy} [policy] - Additional interaction restrictions.
   */
  function action(id, fn, policy) {
    controls.register(id, policy);
    $(id).addEventListener("click", () => {
      // Ignore user actions while the application is releasing resources.
      if (!controls.canRun(id)) return;

      log.add("playground", "action", { action: id });

      const generation = lifecycle.generation;

      // Share error handling between synchronous exceptions and asynchronous rejections.
      /** @param {unknown} error */
      const failed = (error) => {
        if (generation !== lifecycle.generation && id !== "cleanup") return;

        log.error("playground", error);
        report(error);
      };

      // Invoke the handler before crossing an asynchronous boundary to preserve native
      // picker and audio-related user activation.
      try {
        Promise.resolve(fn()).catch(failed).finally(controls.update);
      } catch (error) {
        failed(error);
        controls.update();
      }
    });
  }
  return action;
}
