# Third-Party Notices

## OpenCode (design system and UI component styles)

ForgeAgent's v1.2 interface adapts design tokens (the grey ramp and
semantic colour roles), layout metrics, and several component styles —
the settings list/row layout, the pill switch, the project avatar, and
popover-menu metrics — from the OpenCode desktop app
(https://github.com/anomalyco/opencode), used under the MIT License.
ForgeAgent's own code, server, and branding are its own; no OpenCode
name, logo, or trademark is used.

Core behaviours studied from OpenCode's core and re-implemented in
ForgeAgent's own code (see CORE_STUDY.md): the provider retry policy
shape (retryable-status classification, exponential backoff honouring
Retry-After) in `src/providers/retry.ts`, and the edit tool's tiered
matching strategy — typographic normalisation, LF-view matching with
line-ending preservation, and the whitespace-insensitive "closest
lines" miss hint — in `src/tools/edit-match.ts`. The normalisation
character set and hint approach in edit-match.ts are closely adapted
from OpenCode's edit tool and are covered by the same MIT License
below.

MIT License

Copyright (c) 2025 opencode

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Fonts

- Inter (variable) — Copyright The Inter Project Authors, SIL Open Font
  License 1.1, via @fontsource-variable/inter.
- JetBrains Mono (variable) — Copyright The JetBrains Mono Project
  Authors, SIL Open Font License 1.1, via
  @fontsource-variable/jetbrains-mono.
