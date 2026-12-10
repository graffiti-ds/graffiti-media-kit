/*------------------------------------------------------------
 *  Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Provides activation and recovery coordination for a microphone monitoring audio context.
 *
 * Browser autoplay policies can defer Web Audio activation until a trusted user interaction.
 * A native resume promise may remain pending even when later interactions permit another
 * activation attempt. Native state changes, rather than promise completion alone, establish
 * whether the context is running.
 *
 * The coordinator shares pending activation observations, limits repeated native resume
 * attempts and listens for trusted interactions while monitoring is interrupted. The caller
 * retains ownership of the audio context, the media stream and the processing graph.
 *
 * Activation confirms native running state only. Audio processing clock progression must
 * be verified separately before treating the processing environment as operational.
 */

import { MediaError, normalizeError } from "../shared/media-error.js";
import { abortError, deferred } from "../internal/async.js";

/** Minimum spacing between opportunistic native resume attempts. */
const RESUME_RETRY_INTERVAL_MS = 100;

/**
 * Native context states, including the interruption state exposed by some browsers but not
 * represented in the standard TypeScript DOM type.
 */
type ContextState = AudioContextState | "interrupted";
/**
 * Origin of a native resume attempt. The origin determines whether a failure is reported to
 * the startup observer, an explicit resume request or neither.
 */
type AttemptKind = "initial" | "explicit" | "automatic";

/**
 * Shared explicit activation request. Concurrent callers observe the same completion
 * promise and deadline, even when additional native resume attempts are made.
 */
interface ExplicitResume {
  id: number;
  completion: ReturnType<typeof deferred<void>>;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Coordinates activation for one monitoring session. Startup waits for one shared running-state
 * observation per interruption, while concurrent explicit resume requests share a bounded operation.
 * Automatic recovery never creates an additional running-state waiter or cancellation listener.
 *
 * A native resume promise may remain pending until a subsequent trusted interaction. Such an
 * operation cannot be cancelled by JavaScript, so eligible interactions may make another native
 * attempt after a short cooldown rather than waiting indefinitely for the previous one.
 *
 * The caller owns the context and must dispose this coordinator during session cleanup.
 *
 * @param context - Native context owned by the monitoring session.
 * @param signal - Session cancellation signal, used to preserve the termination reason.
 * @param onStateChange - Reconciles the controller's measurements, health and state notifications.
 * @returns Coordinator for activation, running-state observation and listener cleanup.
 */
export function createAudioActivation(
  context: AudioContext,
  signal: AbortSignal,
  onStateChange: (state: ContextState) => void
) {
  const ownerDocument = document;
  let disposed = false;
  let lastState: ContextState | undefined;
  let lastResumeAt = -Infinity;
  let epoch = 0;
  let running = deferred<void>();
  let explicit: ExplicitResume | undefined;
  let nextExplicitId = 0;

  const inactive = () => disposed || signal.aborted;

  /**
   * Settles the current explicit activation request and clears its deadline.
   *
   * Removing the request before settlement prevents subsequent native callbacks from
   * completing it again.
   *
   * @param error - Optional failure to report to all callers sharing the request.
   */
  function finishExplicit(error?: MediaError) {
    const pending = explicit;
    if (!pending) return;
    explicit = undefined;
    clearTimeout(pending.timer);
    if (error) pending.completion.reject(error);
    else pending.completion.resolve();
  }

  /**
   * Reconciles observed native state with pending activation requests.
   *
   * Entering the running state resolves both activation observations. Leaving a previously
   * running state creates a new observation epoch, preventing obsolete native failures
   * from affecting a subsequent interruption. The current state is also reported to the
   * monitoring controller so it can update measurements and health.
   */
  function reconcile() {
    if (inactive()) return;
    const current = context.state as ContextState;
    if (current === "running") {
      running.resolve();
      finishExplicit();
    } else if (lastState === "running") {
      // A new interruption must not inherit completion or failure from an earlier activation.
      epoch++;
      running = deferred<void>();
      lastResumeAt = -Infinity;
    }
    lastState = current;
    onStateChange(current);
  }

  /**
   * Requests native activation without crossing an asynchronous boundary first.
   *
   * The attempt captures its interruption epoch so that delayed native failures cannot
   * reject observations belonging to a later interruption. Automatic recovery failures
   * are best-effort and do not terminate a pending explicit request.
   *
   * @param kind - Origin of the activation attempt and its failure handling policy.
   * @param explicitId - Identity of the explicit request, when applicable.
   */
  function attempt(kind: AttemptKind, explicitId?: number) {
    if (inactive() || context.state === "running" || context.state === "closed") return;
    const attemptedEpoch = epoch;
    lastResumeAt = performance.now();

    const failed = (cause: unknown) => {
      if (inactive()) return;
      reconcile();
      if (inactive() || epoch !== attemptedEpoch || context.state === "running") return;
      const error = normalizeError(cause, "audio-context-unavailable", "audio-context-resume");
      if (kind === "initial") running.reject(error);
      else if (kind === "explicit" && explicit?.id === explicitId) finishExplicit(error);
      // Opportunistic recovery is best-effort; retain the session and its original deadline.
    };

    try {
      // Do not race each native promise against the shared running-state promise: doing so
      // would retain one additional waiter per interaction while activation is blocked.
      void context.resume().then(reconcile, failed);
    } catch (error) {
      failed(error);
    }
  }

  /**
   * Checks whether the cooldown since the last native resume attempt has elapsed.
   *
   * @returns Whether another opportunistic resume attempt is eligible.
   */
  function canRetry() {
    return performance.now() - lastResumeAt >= RESUME_RETRY_INTERVAL_MS;
  }

  /**
   * Attempts recovery during an eligible trusted user interaction.
   *
   * Synthetic events, repeated key presses and interactions without active user activation
   * are ignored. Running and closed contexts do not need recovery. The cooldown limits
   * repeated calls when a browser leaves earlier native resume promises pending.
   *
   * @param event - Native click or keyboard event received by the document.
   */
  function recover(event: Event) {
    if (inactive() || !event.isTrusted || navigator.userActivation?.isActive === false ||
      (event.type === "keydown" && (event as KeyboardEvent).repeat) ||
      context.state === "running" || context.state === "closed") return;

    reconcile();
    if (canRetry()) attempt("automatic");
  }

  context.addEventListener("statechange", reconcile);
  ownerDocument.addEventListener("click", recover);
  ownerDocument.addEventListener("keydown", recover);

  return {
    reconcile,

    /**
     * Publishes the initial native state and requests activation within the original interaction.
     *
     * The returned promise observes actual running-state evidence. The caller owns the startup
     * deadline and is responsible for terminating the monitoring session on failure.
     *
     * @returns Shared promise for the initial running-state observation.
     */
    start(): Promise<void> {
      reconcile();
      if (inactive()) return running.promise;
      const initial = running.promise;
      attempt("initial");
      return initial;
    },

    /**
     * Observes the running state for the current interruption epoch without initiating resume.
     *
     * @returns Shared running-state promise for the current epoch.
     */
    waitUntilRunning(): Promise<void> {
      return running.promise;
    },

    /**
     * Requests explicit native activation with a bounded completion deadline.
     *
     * Concurrent callers share the pending request and its original deadline. Additional native
     * attempts respect the cooldown, but the first explicit attempt is allowed immediately so
     * it can use the current trusted interaction.
     *
     * @param timeout - Maximum duration of a new explicit request, in milliseconds.
     * @returns Promise resolving when the context reports a running state.
     */
    resume(timeout: number): Promise<void> {
      reconcile();
      if (inactive()) return Promise.reject(abortError(signal));
      if (context.state === "running") return Promise.resolve();
      if (explicit) {
        const pending = explicit;
        if (canRetry()) attempt("explicit", pending.id);
        return pending.completion.promise;
      }

      const completion = deferred<void>();
      const id = ++nextExplicitId;
      const timer = setTimeout(() => finishExplicit(new MediaError(
        "timeout", "Audio context did not resume.", undefined, "audio-context-resume"
      )), timeout);
      explicit = { id, completion, timer };
      // The first explicit retry is not throttled by the initial startup attempt: a caller
      // may be executing this method from the first interaction that permits activation.
      attempt("explicit", id);
      return completion.promise;
    },

    /**
     * Disables activation recovery and rejects pending internal observations.
     *
     * Native state and document interaction listeners are removed, and any explicit deadline
     * is cleared. Late native resume callbacks are ignored. This operation is idempotent and
     * does not suspend or close the audio context, which remains owned by the caller.
     */
    dispose() {
      if (disposed) return;
      disposed = true;
      context.removeEventListener("statechange", reconcile);
      ownerDocument.removeEventListener("click", recover);
      ownerDocument.removeEventListener("keydown", recover);
      const error = abortError(signal);
      running.reject(error);
      finishExplicit(error);
    }
  };
}
