/*------------------------------------------------------------
 *  Graffiti.MediaKit Playground
 *------------------------------------------------------------*/

/**
 * Combines module-specific control availability with application-wide action restrictions.
 * Local availability is retained separately so clearing a restriction cannot accidentally
 * enable an unavailable action or leave an otherwise available action disabled.
 *
 * @param {import("../../types.js").ControlContext} options - The control synchronization services.
 * @returns {import("../../types.js").ControlCoordinator} The control coordinator.
 */
export function createControls({ $, set, modules, isCleaning, isProbing }) {
  /** @type {Map<string, {enabled: boolean, blockedDuringProbe: boolean}>} */
  const actions = new Map();

  /**
   * Combines the stored local availability with the current global restrictions.
   *
   * @param {{enabled: boolean, blockedDuringProbe: boolean}} action - The registered action policy.
   * @returns {boolean} Whether the action is permitted by both policy layers.
   */
  function allowed(action) {
    return action.enabled && !isCleaning() && !(action.blockedDuringProbe && isProbing());
  }

  /**
   * Registers an action and its additional interaction requirements.
   *
   * @param {string} id - The action element identifier.
   * @param {import("../../types.js").ActionPolicy} [policy] - Additional restrictions.
   * @throws {Error} If the action ID is already registered or its element is missing.
   */
  function register(id, { blockedDuringProbe = false } = {}) {
    if (actions.has(id)) throw new Error(`Duplicate playground action: ${id}`);
    const element = /** @type {HTMLButtonElement} */ ($(id));
    actions.set(id, { enabled: !element.disabled, blockedDuringProbe });
  }

  /**
   * Updates local availability without bypassing application-wide restrictions.
   *
   * @type {import("../../types.js").ControlLookup}
   */
  function setControl(id, enabled) {
    const action = actions.get(id);
    if (action) {
      action.enabled = !!enabled;
      set(id, allowed(action));
    } else set(id, enabled);
  }

  /**
   * Checks the same policy for programmatic events as for visible button availability.
   *
   * @param {string} id - The action element identifier.
   * @returns {boolean} Whether the registered action can be invoked now.
   */
  function canRun(id) {
    const action = actions.get(id);
    if (!action || !allowed(action)) return false;
    const element = /** @type {HTMLButtonElement} */ ($(id));
    return !element.disabled;
  }

  /** Refreshes local decisions and reapplies restrictions to every registered action. */
  function update() {
    for (const module of modules) module.update();
    for (const [id, action] of actions) set(id, allowed(action));
  }

  return { register, set: setControl, canRun, update };
}
