# Third-party notices

The original Windows screen capture helper adapted `CaptureScreenBitmap` from [FocusToolWin's ScreenshotService](https://github.com/YaRus02/FocusToolWin/blob/6ae324854e575704a29d049156dc9ae9958dc96f/Services/ScreenshotService.cs#L96-L111). The current helper uses the Windows GDI device-independent bitmap APIs directly.

MIT License

Copyright (c) 2026 YaRus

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

## eSearch

AnnotationCapture reuses the eSearch 15.6.1 screenshot annotation editor and its settings, icons, and UI foundations. eSearch is Copyright xushengfeng and contributors, licensed under GNU GPL v3. See LICENSE and README.eSearch.md.

This modified application is distributed under GPL-3.0. Corresponding source, build instructions, and the exact source tag accompany each release. No API credentials or user archives are included.

Electron is MIT licensed; Fabric.js is MIT licensed; erase2d is MIT licensed; dkh-ui is Apache-2.0 licensed. The application distribution retains Electron's LICENSE and LICENSES.chromium.html. Dependency licenses are retained in their packages.

## Pressure-sensitive ink

perfect-freehand 1.2.3, Copyright Steve Ruiz, is distributed under MIT. Its license is included in THIRD_PARTY_LICENSES.txt. Upstream: https://github.com/steveruizok/perfect-freehand. Pen input uses the device's actual pressure; mouse input does not simulate pressure.

## Formula typesetting

MathJax 4.1.3 and the MathJax STIX2 / New Computer Modern SVG font packages 4.1.3 are distributed under Apache-2.0. MathJax's license is included in `out/renderer/mathjax/LICENSE-MathJax`. Font package metadata declares Apache-2.0; no operating-system fonts or remotely hosted font resources are used at runtime. Upstream: https://github.com/mathjax/MathJax and https://github.com/mathjax/MathJax-fonts.

## Scribble to erase

`src/renderer/annotation/scribbleGeometry.ts` adapts the [FineNotes 2.10.0 scribble detector](https://github.com/Joost-8/FineNotes/blob/b65f5a04f2843393275f3d05c73b1c9c0b2d3e9d/src/ink/scribble.ts), by Joost and contributors, licensed under GPL-3.0-or-later. AnnotationCapture uses its own ink-contact test to select strokes for deletion. See LICENSE for the GPLv3 text.

## Recognition diagnostic encryption

jose 6.3.1 (https://github.com/panva/jose) is used to encrypt recognition reports before sending them to the shared gateway.

The MIT License (MIT)

Copyright (c) 2018 Filip Skokan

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

## Private anchor fingerprints

@noble/hashes 2.2.0 (https://github.com/paulmillr/noble-hashes) is used for SHA-256 fingerprints of browser anchor content.

The MIT License (MIT)

Copyright (c) 2022 Paul Miller (https://paulmillr.com)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the “Software”), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
