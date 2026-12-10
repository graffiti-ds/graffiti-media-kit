[![npm](https://img.shields.io/npm/v/@stuebersystems/graffiti-media-kit.svg)](https://www.npmjs.com/package/@stuebersystems/graffiti-media-kit)
![GitHub](https://img.shields.io/github/license/graffiti-ds/graffiti-media-kit)

# Graffiti.MediaKit

A small, framework-independent [TypeScript](https://www.typescriptlang.org/) library for native browser media acquisition, recording, microphone monitoring and speech recognition.

+ Passive API capability and permission inspection.
+ Native attachment selection with one system-managed attachment action, or separate file, image, video and camera requests.
+ Clipboard file paste and drag-and-drop acquisition with synchronous native file snapshots.
+ Media device enumeration, selection, track settings and native still capture with video-frame fallback.
+ Audio recording with required/preferred format negotiation, pause/resume and configurable limits.
+ Microphone peak and RMS monitoring, optional live waveforms and offline recorded waveform generation via Web Audio.
+ Speech-to-text with incremental finalized results, native activity events, duration limits and opt-in bounded restarts; local-only processing by default.
+ Reusable session controllers with instance defaults, per-session overrides, typed errors and ownership-aware cleanup.
+ Session-wide `AbortSignal` cancellation and completion promises for recording and recognition.
+ No runtime dependencies, native ESM and SSR-safe imports.

## Installation

``` sh
npm install @stuebersystems/graffiti-media-kit
```

## Getting started

See the [GitHub wiki](https://github.com/graffiti-ds/graffiti-media-kit/wiki) for documentation, examples and API usage. Explore the [interactive playground](https://graffiti-ds.github.io/graffiti-media-kit/) to try MediaKit directly in your browser.

## Development and testing

### Prerequisites

+ [Node.js](https://nodejs.org/) 22.22.3+, 24.15.0+ or 26+ (within the supported release families).
+ npm 12 (the major version used by both CI pipelines).

Install the locked development dependencies and Playwright browser binaries:

``` sh
npm ci --include=dev
npx playwright install
```

On Linux, use `npx playwright install --with-deps` to install the required system dependencies as well. Repeat the browser installation when Playwright is updated.

### Development commands

Command | Description
------- | -----------
`npm run build` | Compile the library into `dist/`.
`npm run playground` | Build and serve the playground locally.
`npm test` | Build and run library unit and integration tests.
`npm test -- --coverage` | Run library tests and generate a coverage report.
`npm run test:browser` | Build the playground and run the deterministic browser suite in Chromium, Firefox and WebKit.
`npm run test:browser:native` | Build the playground and run strict native audio tests on a media-capable host.
`npm run check` | Build, check playground types and whitespace, run library and release tests, and verify the npm archive.
`npm run check -- --coverage` | Run the same quality gate with coverage enabled.
`npm run clean` | Remove generated output and reports.

For targeted development checks:

Command | Description
------- | -----------
`npm run typecheck` | Check library types without generating files.
`npm run typecheck:playground` | Check playground JavaScript against compiled declarations (build first).
`npm run whitespace:fix` | Normalize line endings, final newlines and trailing whitespace.
`npm run whitespace:check` | Check whitespace without modifying files.
`npm run build:playground` | Build the library and assemble the static playground.

Whitespace commands do not format code or replace editor-based formatting.

Library unit and integration tests use deterministic native browser API simulations. They verify media acquisition, device management, recording, microphone monitoring, speech recognition, cancellation, error handling and resource cleanup without requiring physical media devices or external speech services.

### Source organization

The package exposes one public entry point (`src/index.ts`). Domain implementations live in `src/audio/`, `src/camera/`, `src/devices/`, `src/files/` and `src/speech/`. Native speech declarations and detection belong to `src/speech/speech-api.ts`.

Shared public contracts and capability inspection live in `src/shared/`:

- `capabilities.ts`: passive capability and permission inspection.
- `media-error.ts`: normalized errors and error classification.
- `media-runtime.ts`: operation identifiers and explicit runtime observation contracts.
- `media-health.ts`: continuous health observation contracts.
- `media-session.ts`: common session states, events, subscriptions and options.

`src/internal/` contains reusable implementation infrastructure. Internal file locations are not public package subpaths; import public symbols from the package entry point rather than directly from source or distribution files.

### Test organization

Unit tests are grouped by domain under `tests/unit/`: audio, camera, devices, files, speech and shared controller behavior. Playground integration tests against the compiled library are in `tests/integration/playground/`, release tooling tests in `tests/release/`, and reusable test helpers in `tests/helpers/`.

Compiled-library verification discovers all unit and integration tests recursively. Installed-package verification defaults to the full unit suite; its optional compatibility mode selects existing runtime-sensitive suites. Both installed modes use the distribution copied from the verified npm archive and shared test helpers, not the source build.

### Browser testing

The regular browser suite (`tests/browser/deterministic/`) is separate from the local quality gate. It exercises the playground in Chromium, Firefox and WebKit using real browser APIs, simulated media devices, deterministic audio fixtures and controlled speech recognition events. It does not require a functioning native audio backend for its audio scenarios.

Browser-specific limitations are handled through explicit test skips and controlled simulations of native interactions. The regular suite is used by the GitHub Actions browser matrix; it does not run the strict native audio suite.

To run the tests for one browser or interactively:

``` sh
npm run test:browser -- --project=chromium
npm run test:browser -- --ui
```

Open the HTML browser test report with:

``` sh
npx playwright show-report artifacts/reports/browser/html
```

The opt-in native suite (`tests/browser/native/`) uses real Web Audio processing and native recording instead of the deterministic audio fixtures. It requires the installed Playwright browsers, the necessary operating system media libraries and a functioning native audio backend. Chromium and Firefox use simulated media devices; WebKit skips the microphone scenarios where portable simulated devices are unavailable. Native audio failures are not suppressed when the relevant API is available.

``` sh
npm run test:browser:native
npm run test:browser:native -- --project=firefox
npx playwright show-report artifacts/reports/browser-native/html
```

The native suite can also test an already assembled release playground without rebuilding it by running `npx --no-install playwright test --config=playwright.native.config.mjs`. It is not part of the default CI browser matrix. A passing deterministic suite verifies application integration and recovery behavior, not the availability of the host's actual audio processing or recording backend.

Automated browser tests complement, but do not replace, manual verification with physical cameras, microphones, native file pickers, operating system clipboards and speech recognition services.

### Advanced verification and release preparation

Use `npm run test:compiled` to test an existing library build, optionally with `-- --coverage`. Use `npm run test:release` for isolated release infrastructure tests, and `npm run test:package` to pack and verify an existing build.

Package verification includes:

+ Package metadata and lockfile consistency.
+ Package contents and public API exports.
+ Server-side rendering compatibility and import side effects.
+ Independent offline package installation.
+ TypeScript declaration resolution with NodeNext and Bundler module resolution.
+ Tree-shaking verification using esbuild.
+ Local documentation links.
+ SHA-512 archive integrity.

To prepare both verified publication artifacts and test the exact outputs without rebuilding:

``` sh
npm run release:prepare -- --coverage
npm run test:installed
npx --no-install playwright test
```

The installed-package test verifies archive integrity, enforces the declared Node.js engine requirements, runs a public API smoke test and executes all unit tests against the distribution installed in an independent offline consumer. Use `npm run test:installed -- --compatibility` for the focused CI compatibility suite. It reuses existing tests for SSR, typed arrays, Blob, file selection and transfer, cancellation, timers, event dispatch, speech policy and representative controller operations. The canonical quality gate still runs every unit, integration and release tooling test. The direct Playwright invocation tests the assembled playground without rebuilding it. Avoid running `npm run test:browser` after release preparation when you want to retain these exact artifacts: a new build invalidates both publishable outputs.

Generated output:

Directory               | Description                                      
----------------------- | -----------
`dist/`                 | Compiled JavaScript and TypeScript declarations. 
`artifacts/npm/`        | Verified npm archive and release manifest.       
`artifacts/playground/` | Static playground deployment.                    
`artifacts/reports/`    | Test and coverage reports.                       

## Can I help?

Yes, contributions are welcome! Report bugs, suggest improvements or ask questions via the [Issue Tracker](https://github.com/graffiti-ds/graffiti-media-kit/issues), or submit a [Pull Request](https://github.com/graffiti-ds/graffiti-media-kit/pulls).
