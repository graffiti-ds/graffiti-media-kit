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

## Can I help?

Yes, contributions are welcome! Report bugs, suggest improvements or ask questions via the [Issue Tracker](https://github.com/graffiti-ds/graffiti-media-kit/issues), or submit a [Pull Request](https://github.com/graffiti-ds/graffiti-media-kit/pulls).
