/*------------------------------------------------------------
 *  Graffiti.MediaKit Playground
 *------------------------------------------------------------*/

/**
 * Presents sanitized diagnostic history and exports complete local JSON reports.
 */

import { createDiagnostics } from "./diagnostic-log.js";

/**
 * Connects the diagnostic history to the playground's presentation layer.
 *
 * Renders recent events in reverse chronological order, supports filtering by source and
 * provides actions for clearing and exporting the diagnostic history.
 *
 * Rendering is batched through requestAnimationFrame() so that multiple diagnostic changes
 * within a single frame do not cause repeated DOM updates.
 *
 * @param {import("../../types.js").ElementLookup} $ - The playground element lookup function.
 */
export function setupDiagnostics($) {
  // Identifies a scheduled render and prevents multiple pending animation frame requests.
  /** @type {number | undefined} */
  let frame;

  const log = createDiagnostics({
    onChange: () => {
      frame ??= requestAnimationFrame(render);
    }
  });

  /**
   * Renders the current diagnostic history using the selected source filter.
   *
   * The newest events appear first. Filtering affects only the presentation, not the
   * retained history or the contents of exported diagnostic reports.
   */
  function render() {
    // Release the scheduling guard so subsequent changes can request another render.
    frame = undefined;

    const { events, omitted } = log.snapshot();

    const filter = $("diagnostic-filter").value;
    const visible = filter === "all" ? events : events.filter((event) => event.source === filter);

    // Distinguish visible, retained and discarded events in the history summary.
    $("diagnostic-count").textContent =
      `${visible.length} shown · ${events.length} retained${omitted ? ` · ${omitted} older events omitted` : ""}`;

    const list = $("diagnostic-events");

    // Rebuild the event list from the sanitized snapshot. Reverse a copy to preserve
    // chronological ordering in the underlying diagnostic data.
    list.replaceChildren(
      ...visible
        .slice()
        .reverse()
        .map((event) => {
          const li = document.createElement("li");

          // Display relative event time in seconds with millisecond precision.
          const time = document.createElement("span");
          time.className = "event-time";
          time.textContent = `${(event.elapsedMs / 1000).toFixed(3)} s`;

          const description = document.createElement("span");
          const label = document.createElement("strong");

          label.textContent = `${event.source} · ${event.type}`;
          description.append(label);

          // Format the sanitized properties as readable key-value pairs.
          const details = Object.entries(event.details)
            .map(([key, value]) => `${key}: ${value}`)
            .join(" · ");

          // Omit the secondary details line for events without additional information.
          if (details) {
            const detail = document.createElement("span");
            detail.className = "event-details";
            detail.textContent = details;
            description.append(detail);
          }

          li.append(time, description);

          return li;
        })
    );
  }

  // Schedule a render when the source filter changes without modifying the retained history.
  $("diagnostic-filter").addEventListener("change", () => {
    frame ??= requestAnimationFrame(render);
  });

  // Clear historical events while preserving the latest environment snapshots.
  $("diagnostic-clear").addEventListener("click", () => {
    log.clear();

    $("diagnostic-status").textContent = "Event history cleared.";
  });

  // Export the complete sanitized diagnostic snapshot, independently of the active filter.
  $("diagnostic-export").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(log.snapshot(), null, 2) + "\n"], { type: "application/json" });
    const url = URL.createObjectURL(blob);

    const link = document.createElement("a");
    link.href = url;
    link.download = "media-kit-diagnostics.json";

    try {
      // Trigger a local browser download without transmitting diagnostic data to a server.
      document.body.append(link);
      link.click();

      $("diagnostic-status").textContent = "Diagnostic report prepared for download.";
    } finally {
      // Remove the temporary download element and release its object URL on success or failure.
      link.remove();
      URL.revokeObjectURL(url);
    }
  });

  // Render the initial empty history before returning the diagnostic recorder.
  render();

  return log;
}
