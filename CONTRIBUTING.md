# Contributing to Graffiti.MediaKit

Thank you for your interest in improving Graffiti.MediaKit. Bug reports, feature suggestions, documentation improvements and pull requests are welcome.

## Getting started

You will need:

+ [Node.js](https://nodejs.org/) `^22.22.3`, `^24.15.0` or `>=26.0.0`.
+ npm 12, as used by the CI pipelines.

Fork and clone the repository, then install the locked development dependencies and [Playwright](https://playwright.dev/) browsers:

``` sh
npm ci --include=dev
npx playwright install
```

On Linux, use `npx playwright install --with-deps` to install the required system dependencies. Repeat the browser installation whenever Playwright is updated.

## Development commands

Command | Description
------- | -----------
`npm run build` | Compile the library.
`npm run playground` | Build and serve the interactive playground.
`npm test` | Run unit and integration tests.
`npm test -- --coverage` | Run tests with coverage reporting.
`npm run test:browser` | Run deterministic browser tests.
`npm run test:browser:native` | Run native audio tests on a media-capable host.
`npm run typecheck` | Check library types without emitting files.
`npm run typecheck:playground` | Check playground types against a compiled build.
`npm run whitespace:fix` | Normalize line endings, trailing whitespace and final newlines.
`npm run check` | Run the complete non-browser quality gate, including package verification.
`npm run clean` | Remove generated output and reports.

Whitespace normalization does not replace editor-based code formatting.

## Project structure

Directory | Purpose
--------- | -------
`src/` | Library implementation and public entry point (`index.ts`).
`src/shared/` | Shared public contracts, capabilities, errors and health diagnostics.
`src/internal/` | Reusable internal implementation infrastructure.
`playground/` | Interactive demonstration application.
`tests/unit/` | Domain-specific library tests.
`tests/integration/` | Playground integration tests.
`tests/browser/` | Deterministic and native browser tests.
`tests/release/` | Package and release tooling tests.
`scripts/` | Build, test and release automation.

## Development guidelines

+ Keep the library framework-independent and free of runtime dependencies.
+ Prefer native browser APIs and feature detection over browser-specific assumptions.
+ Preserve SSR-safe imports and passive controller initialization.
+ Pay particular attention to resource ownership, cancellation, asynchronous lifecycle transitions and cleanup.
+ Preserve privacy by default. Do not introduce implicit remote speech processing or unnecessary hardware access.
+ Follow the existing TypeScript, JavaScript and TSDoc conventions. Document public contracts and non-obvious implementation decisions.
+ Add regression tests for bug fixes and tests for new behavior. Update the public documentation and playground where appropriate.

## Testing

Run the quality gate before submitting a pull request:

``` sh
npm run check
npm run test:browser
```

Unit and integration tests use deterministic native API simulations. The regular Playwright suite covers Chromium, Firefox and WebKit without requiring a functioning host audio backend for its deterministic audio scenarios.

To test a specific browser:

```sh
npm run test:browser -- --project=chromium
```

Changes affecting native audio processing or recording should also be verified on a media-capable host using `npm run test:browser:native`. This opt-in suite uses real native processing and encoding and is not part of the default CI browser matrix. Manual testing with physical devices remains important for hardware- and permission-dependent behavior.

Test and coverage reports are available under `artifacts/reports/`.

## Release verification

Maintainers can prepare and test the exact publication artifacts without rebuilding:

```sh
npm run release:prepare -- --coverage
npm run test:installed
npx --no-install playwright test
```

Package verification checks metadata, contents, public exports, SSR safety, offline installation, TypeScript declarations, tree shaking and archive integrity. Use `npm run test:installed -- --compatibility` for the focused runtime compatibility suite.

Verified artifacts are written to `artifacts/npm/` and `artifacts/playground/`. Do not rebuild after release preparation when verifying these exact artifacts, as a new build invalidates them.

## Submitting changes

Open an issue for significant changes before starting implementation. For bug reports, include reproduction steps, expected and actual behavior, and relevant browser, operating system and library versions. Remove sensitive media, transcripts and device identifiers from diagnostic reports before sharing them.

Create a focused pull request with a clear description of the change, its motivation and the tests performed. Avoid unrelated refactoring and do not commit generated build or release artifacts. Always work on a separate branch and never commit directly to `main`.

Graffiti.MediaKit is licensed under the GNU Affero General Public License v3.0 ([AGPL-3.0-only](LICENSE)). Contributions are made under the same license.
