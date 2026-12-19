# Changelog

## 1.1.0 — 2026-12-19

- Reworked the workbench into a cooled graphite optical-instrument interface with mono readouts, reticle marks, measurement scales, signal-green and orange accents, and purpose-built desktop and mobile layouts.
- Opening the app now shows usable inputs, current results, and primary actions immediately. Three calculation modes are arranged on a vertical instrument rail on desktop and a horizontal control strip on mobile.
- Added a discoverable `/工具介绍/` button that opens a native modal dialog with purpose, worked examples, model scope, and a link to the offline manual. It supports close controls, backdrop click, Escape, focus containment, and focus return.
- Rewrote interface, guide, manifest, package, and README copy in a direct technical voice without rhetorical-question headlines. Calculation formulas, validation ranges, and default results are unchanged.
- Rebuilt `docs/GUIDE.html` and `docs/guide.css` as a dark, independent field manual with formulas, examples, input ranges, and offline/local-data notes.
- Updated PWA metadata to version 1.1.0 and cache `framecalc-v1.1.0-r1`; removed the unused serif webfont and added the manual stylesheet to the offline core. Updated README previews with new desktop, mobile, and manual captures.
- Added repeatable Chrome/Playwright acceptance coverage for first-screen operation, the introduction dialog, copy review, instrument design tokens, arithmetic regression, responsive overflow, and offline behavior.

## 1.0.0 — 2026-12-19

- First public release of 取景尺 Framecalc.
- Three local-only calculators: framing geometry, thin-lens depth of field, and ND/long-exposure timing.
- Custom sensor dimensions, crop factor, full-frame equivalent focal length, hyperfocal distance, near/far/total depth of field, and an infinite-focus marker.
- Stackable ND stops, common filter presets, fractional and decimal shutter input, camera-common shutter suggestions, and long-exposure review reminders.
- Accessible mode switching, inline validation, reversible defaults, plain-text result slips, local persistence, strict CSP, PWA install metadata, and an offline guide.
- Verified with Node unit tests and a 116-check Chrome/Playwright regression covering interaction, keyboard use, persistence, clipboard output, and offline behavior.
