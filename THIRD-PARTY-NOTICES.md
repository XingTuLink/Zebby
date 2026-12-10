# 第三方依赖许可清单

> 本文件由脚本根据各工作区的生产依赖树生成，列出随 Zebby 分发的 JavaScript/TypeScript 第三方组件及其许可证。
>
> 桌面端 Rust 依赖（Tauri 及其 crates）未列入本表，其版本与许可证见 `apps/desktop/src-tauri/Cargo.lock` 及各 crate 的 LICENSE 文件。

共 278 个第三方包。

## 许可证分布

| 许可证 | 包数量 |
|---|---|
| MIT | 238 |
| ISC | 15 |
| BSD-3-Clause | 8 |
| BSD-2-Clause | 5 |
| Apache-2.0 | 4 |
| Apache-2.0 OR MIT | 1 |
| Unlicense | 1 |
| MIT（上游声明） | 1 |
| MIT/X11 | 1 |
| BSD | 1 |
| EPL-2.0 | 1 |
| (MIT OR GPL-3.0-or-later) | 1 |
| (MIT AND Zlib) | 1 |

## 特殊说明

- **elkjs 0.9.3（EPL-2.0）**：作为 mermaid 的布局依赖以未修改形式随前端分发，源代码可从 [kieler/elkjs](https://github.com/kieler/elkjs) 获取；EPL-2.0 全文见该仓库。
- **jszip 3.10.2（MIT OR GPL-3.0-or-later）**：本项目按 MIT 许可证使用。
- **buffers 0.1.1**：包内未声明许可证字段；上游仓库由 James Halliday 以 MIT 许可证发布，此处按 MIT 标注。
- **Rust / Tauri 依赖**：未列入上表，版本与许可证见 `apps/desktop/src-tauri/Cargo.lock` 及各 crate 的 LICENSE。

## 依赖清单

| 包 | 版本 | 许可证 | |
|---|---|---| |
| @antfu/install-pkg | 2.1.0 | MIT | [https://github.com/antfu-collective/install-pkg](https://github.com/antfu-collective/install-pkg) |
| @babel/runtime | 7.29.7 | MIT | [https://github.com/babel/babel](https://github.com/babel/babel) |
| @braintree/sanitize-url | 7.1.2 | MIT | [https://github.com/braintree/sanitize-url](https://github.com/braintree/sanitize-url) |
| @fast-csv/format | 4.3.5 | MIT | [https://github.com/C2FO/fast-csv](https://github.com/C2FO/fast-csv) |
| @fast-csv/parse | 4.3.6 | MIT | [https://github.com/C2FO/fast-csv](https://github.com/C2FO/fast-csv) |
| @iconify/types | 2.0.0 | MIT | [https://github.com/iconify/iconify](https://github.com/iconify/iconify) |
| @iconify/utils | 3.1.7 | MIT | [https://github.com/iconify/iconify](https://github.com/iconify/iconify) |
| @mixmark-io/domino | 2.2.0 | BSD-2-Clause | [https://github.com/mixmark-io/domino](https://github.com/mixmark-io/domino) |
| @tanstack/query-core | 5.104.1 | MIT | [https://github.com/TanStack/query](https://github.com/TanStack/query) |
| @tanstack/react-query | 5.104.1 | MIT | [https://github.com/TanStack/query](https://github.com/TanStack/query) |
| @tauri-apps/api | 2.12.4 | Apache-2.0 OR MIT | [https://github.com/tauri-apps/tauri](https://github.com/tauri-apps/tauri) |
| @types/d3 | 7.4.3 | MIT | [https://github.com/DefinitelyTyped/DefinitelyTyped](https://github.com/DefinitelyTyped/DefinitelyTyped) |
| @types/d3-array | 3.2.2 | MIT | [https://github.com/DefinitelyTyped/DefinitelyTyped](https://github.com/DefinitelyTyped/DefinitelyTyped) |
| @types/d3-axis | 3.0.6 | MIT | [https://github.com/DefinitelyTyped/DefinitelyTyped](https://github.com/DefinitelyTyped/DefinitelyTyped) |
| @types/d3-brush | 3.0.6 | MIT | [https://github.com/DefinitelyTyped/DefinitelyTyped](https://github.com/DefinitelyTyped/DefinitelyTyped) |
| @types/d3-chord | 3.0.6 | MIT | [https://github.com/DefinitelyTyped/DefinitelyTyped](https://github.com/DefinitelyTyped/DefinitelyTyped) |
| @types/d3-color | 3.1.3 | MIT | [https://github.com/DefinitelyTyped/DefinitelyTyped](https://github.com/DefinitelyTyped/DefinitelyTyped) |
| @types/d3-contour | 3.0.6 | MIT | [https://github.com/DefinitelyTyped/DefinitelyTyped](https://github.com/DefinitelyTyped/DefinitelyTyped) |
| @types/d3-delaunay | 6.0.4 | MIT | [https://github.com/DefinitelyTyped/DefinitelyTyped](https://github.com/DefinitelyTyped/DefinitelyTyped) |
| @types/d3-dispatch | 3.0.7 | MIT | [https://github.com/DefinitelyTyped/DefinitelyTyped](https://github.com/DefinitelyTyped/DefinitelyTyped) |
| @types/d3-drag | 3.0.7 | MIT | [https://github.com/DefinitelyTyped/DefinitelyTyped](https://github.com/DefinitelyTyped/DefinitelyTyped) |
| @types/d3-dsv | 3.0.7 | MIT | [https://github.com/DefinitelyTyped/DefinitelyTyped](https://github.com/DefinitelyTyped/DefinitelyTyped) |
| @types/d3-ease | 3.0.2 | MIT | [https://github.com/DefinitelyTyped/DefinitelyTyped](https://github.com/DefinitelyTyped/DefinitelyTyped) |
| @types/d3-fetch | 3.0.7 | MIT | [https://github.com/DefinitelyTyped/DefinitelyTyped](https://github.com/DefinitelyTyped/DefinitelyTyped) |
| @types/d3-force | 3.0.10 | MIT | [https://github.com/DefinitelyTyped/DefinitelyTyped](https://github.com/DefinitelyTyped/DefinitelyTyped) |
| @types/d3-format | 3.0.4 | MIT | [https://github.com/DefinitelyTyped/DefinitelyTyped](https://github.com/DefinitelyTyped/DefinitelyTyped) |
| @types/d3-geo | 3.1.1 | MIT | [https://github.com/DefinitelyTyped/DefinitelyTyped](https://github.com/DefinitelyTyped/DefinitelyTyped) |
| @types/d3-hierarchy | 3.1.7 | MIT | [https://github.com/DefinitelyTyped/DefinitelyTyped](https://github.com/DefinitelyTyped/DefinitelyTyped) |
| @types/d3-interpolate | 3.0.4 | MIT | [https://github.com/DefinitelyTyped/DefinitelyTyped](https://github.com/DefinitelyTyped/DefinitelyTyped) |
| @types/d3-path | 3.1.1 | MIT | [https://github.com/DefinitelyTyped/DefinitelyTyped](https://github.com/DefinitelyTyped/DefinitelyTyped) |
| @types/d3-polygon | 3.0.2 | MIT | [https://github.com/DefinitelyTyped/DefinitelyTyped](https://github.com/DefinitelyTyped/DefinitelyTyped) |
| @types/d3-quadtree | 3.0.6 | MIT | [https://github.com/DefinitelyTyped/DefinitelyTyped](https://github.com/DefinitelyTyped/DefinitelyTyped) |
| @types/d3-random | 3.0.4 | MIT | [https://github.com/DefinitelyTyped/DefinitelyTyped](https://github.com/DefinitelyTyped/DefinitelyTyped) |
| @types/d3-scale | 4.0.9 | MIT | [https://github.com/DefinitelyTyped/DefinitelyTyped](https://github.com/DefinitelyTyped/DefinitelyTyped) |
| @types/d3-scale-chromatic | 3.1.0 | MIT | [https://github.com/DefinitelyTyped/DefinitelyTyped](https://github.com/DefinitelyTyped/DefinitelyTyped) |
| @types/d3-selection | 3.0.12 | MIT | [https://github.com/DefinitelyTyped/DefinitelyTyped](https://github.com/DefinitelyTyped/DefinitelyTyped) |
| @types/d3-shape | 3.2.0 | MIT | [https://github.com/DefinitelyTyped/DefinitelyTyped](https://github.com/DefinitelyTyped/DefinitelyTyped) |
| @types/d3-time | 3.0.4 | MIT | [https://github.com/DefinitelyTyped/DefinitelyTyped](https://github.com/DefinitelyTyped/DefinitelyTyped) |
| @types/d3-time-format | 4.0.3 | MIT | [https://github.com/DefinitelyTyped/DefinitelyTyped](https://github.com/DefinitelyTyped/DefinitelyTyped) |
| @types/d3-timer | 3.0.2 | MIT | [https://github.com/DefinitelyTyped/DefinitelyTyped](https://github.com/DefinitelyTyped/DefinitelyTyped) |
| @types/d3-transition | 3.0.9 | MIT | [https://github.com/DefinitelyTyped/DefinitelyTyped](https://github.com/DefinitelyTyped/DefinitelyTyped) |
| @types/d3-zoom | 3.0.9 | MIT | [https://github.com/DefinitelyTyped/DefinitelyTyped](https://github.com/DefinitelyTyped/DefinitelyTyped) |
| @types/geojson | 7946.0.16 | MIT | [https://github.com/DefinitelyTyped/DefinitelyTyped](https://github.com/DefinitelyTyped/DefinitelyTyped) |
| @types/node | 14.18.63 | MIT | [https://github.com/DefinitelyTyped/DefinitelyTyped](https://github.com/DefinitelyTyped/DefinitelyTyped) |
| @types/turndown | 5.0.6 | MIT | [https://github.com/DefinitelyTyped/DefinitelyTyped](https://github.com/DefinitelyTyped/DefinitelyTyped) |
| @uiw/codemirror-extensions-basic-setup | 4.25.12 | MIT | [https://github.com/uiwjs/react-codemirror](https://github.com/uiwjs/react-codemirror) |
| @uiw/react-codemirror | 4.25.12 | MIT | [https://github.com/uiwjs/react-codemirror](https://github.com/uiwjs/react-codemirror) |
| @xmldom/xmldom | 0.8.15 | MIT | [https://github.com/xmldom/xmldom](https://github.com/xmldom/xmldom) |
| archiver | 5.3.2 | MIT | [https://github.com/archiverjs/node-archiver](https://github.com/archiverjs/node-archiver) |
| archiver-utils | 2.1.0 | MIT | [https://github.com/archiverjs/archiver-utils](https://github.com/archiverjs/archiver-utils) |
| archiver-utils | 3.0.4 | MIT | [https://github.com/archiverjs/archiver-utils](https://github.com/archiverjs/archiver-utils) |
| argparse | 1.0.10 | MIT | [https://github.com/nodeca/argparse](https://github.com/nodeca/argparse) |
| array-buffer-byte-length | 1.0.2 | MIT | [https://github.com/inspect-js/array-buffer-byte-length](https://github.com/inspect-js/array-buffer-byte-length) |
| arraybuffer.prototype.slice | 1.0.4 | MIT | [https://github.com/es-shims/ArrayBuffer.prototype.slice](https://github.com/es-shims/ArrayBuffer.prototype.slice) |
| async | 3.2.6 | MIT | [https://github.com/caolan/async](https://github.com/caolan/async) |
| async-function | 1.0.0 | MIT | [https://github.com/ljharb/async-function](https://github.com/ljharb/async-function) |
| available-typed-arrays | 1.0.7 | MIT | [https://github.com/inspect-js/available-typed-arrays](https://github.com/inspect-js/available-typed-arrays) |
| balanced-match | 1.0.2 | MIT | [https://github.com/juliangruber/balanced-match](https://github.com/juliangruber/balanced-match) |
| base64-js | 1.5.1 | MIT | [https://github.com/beatgammit/base64-js](https://github.com/beatgammit/base64-js) |
| big-integer | 1.6.52 | Unlicense | [https://github.com/peterolson/BigInteger.js](https://github.com/peterolson/BigInteger.js) |
| binary | 0.3.0 | MIT | [http://github.com/substack/node-binary](http://github.com/substack/node-binary) |
| bl | 4.1.0 | MIT | [https://github.com/rvagg/bl](https://github.com/rvagg/bl) |
| bluebird | 3.4.7 | MIT | [https://github.com/petkaantonov/bluebird](https://github.com/petkaantonov/bluebird) |
| brace-expansion | 1.1.21 | MIT | [https://github.com/juliangruber/brace-expansion](https://github.com/juliangruber/brace-expansion) |
| brace-expansion | 2.1.7 | MIT | [https://github.com/juliangruber/brace-expansion](https://github.com/juliangruber/brace-expansion) |
| buffer | 5.7.1 | MIT | [https://github.com/feross/buffer](https://github.com/feross/buffer) |
| buffer-crc32 | 0.2.13 | MIT | [https://github.com/brianloveswords/buffer-crc32](https://github.com/brianloveswords/buffer-crc32) |
| buffer-indexof-polyfill | 1.0.2 | MIT | [https://github.com/sarosia/buffer-indexof-polyfill](https://github.com/sarosia/buffer-indexof-polyfill) |
| buffers | 0.1.1 | MIT（上游声明） | [http://github.com/substack/node-buffers](http://github.com/substack/node-buffers) |
| call-bind | 1.0.9 | MIT | [https://github.com/ljharb/call-bind](https://github.com/ljharb/call-bind) |
| call-bind-apply-helpers | 1.0.2 | MIT | [https://github.com/ljharb/call-bind-apply-helpers](https://github.com/ljharb/call-bind-apply-helpers) |
| call-bound | 1.0.4 | MIT | [https://github.com/ljharb/call-bound](https://github.com/ljharb/call-bound) |
| chainsaw | 0.1.0 | MIT/X11 | [http://github.com/substack/node-chainsaw](http://github.com/substack/node-chainsaw) |
| compress-commons | 4.1.2 | MIT | [https://github.com/archiverjs/node-compress-commons](https://github.com/archiverjs/node-compress-commons) |
| concat-map | 0.0.1 | MIT | [https://github.com/substack/node-concat-map](https://github.com/substack/node-concat-map) |
| cookie | 1.1.1 | MIT | [https://github.com/jshttp/cookie](https://github.com/jshttp/cookie) |
| core-util-is | 1.0.3 | MIT | [https://github.com/isaacs/core-util-is](https://github.com/isaacs/core-util-is) |
| cose-base | 1.0.3 | MIT | [https://github.com/iVis-at-Bilkent/cose-base](https://github.com/iVis-at-Bilkent/cose-base) |
| cose-base | 2.2.0 | MIT | [https://github.com/iVis-at-Bilkent/cose-base](https://github.com/iVis-at-Bilkent/cose-base) |
| crc-32 | 1.2.2 | Apache-2.0 | [https://github.com/SheetJS/js-crc32](https://github.com/SheetJS/js-crc32) |
| crc32-stream | 4.0.3 | MIT | [https://github.com/archiverjs/node-crc32-stream](https://github.com/archiverjs/node-crc32-stream) |
| croner | 11.0.0 | MIT | [https://github.com/Hexagon/croner](https://github.com/Hexagon/croner) |
| cytoscape-cose-bilkent | 4.1.0 | MIT | [https://github.com/cytoscape/cytoscape.js-cose-bilkent](https://github.com/cytoscape/cytoscape.js-cose-bilkent) |
| cytoscape-fcose | 2.2.0 | MIT | [https://github.com/iVis-at-Bilkent/cytoscape.js-fcose](https://github.com/iVis-at-Bilkent/cytoscape.js-fcose) |
| d3-array | 2.12.1 | BSD-3-Clause | [https://github.com/d3/d3-array](https://github.com/d3/d3-array) |
| d3-path | 1.0.9 | BSD-3-Clause | [https://github.com/d3/d3-path](https://github.com/d3/d3-path) |
| d3-sankey | 0.12.3 | BSD-3-Clause | [https://github.com/d3/d3-sankey](https://github.com/d3/d3-sankey) |
| d3-shape | 1.3.7 | BSD-3-Clause | [https://github.com/d3/d3-shape](https://github.com/d3/d3-shape) |
| dagre-d3-es | 7.0.14 | MIT | [https://github.com/tbo47/dagre-es](https://github.com/tbo47/dagre-es) |
| data-view-buffer | 1.0.2 | MIT | [https://github.com/inspect-js/data-view-buffer](https://github.com/inspect-js/data-view-buffer) |
| data-view-byte-length | 1.0.2 | MIT | [https://github.com/inspect-js/data-view-byte-length](https://github.com/inspect-js/data-view-byte-length) |
| data-view-byte-offset | 1.0.1 | MIT | [https://github.com/inspect-js/data-view-byte-offset](https://github.com/inspect-js/data-view-byte-offset) |
| dayjs | 1.11.23 | MIT | [https://github.com/iamkun/dayjs](https://github.com/iamkun/dayjs) |
| define-data-property | 1.1.4 | MIT | [https://github.com/ljharb/define-data-property](https://github.com/ljharb/define-data-property) |
| define-properties | 1.2.1 | MIT | [https://github.com/ljharb/define-properties](https://github.com/ljharb/define-properties) |
| dingbat-to-unicode | 1.0.2 | BSD-2-Clause | [https://github.com/mwilliamson/dingbat-to-unicode](https://github.com/mwilliamson/dingbat-to-unicode) |
| duck | 0.1.12 | BSD | [https://github.com/mwilliamson/duck.js](https://github.com/mwilliamson/duck.js) |
| dunder-proto | 1.0.1 | MIT | [https://github.com/es-shims/dunder-proto](https://github.com/es-shims/dunder-proto) |
| duplexer2 | 0.1.4 | BSD-3-Clause | [https://github.com/deoxxa/duplexer2](https://github.com/deoxxa/duplexer2) |
| echarts | 6.1.0 | Apache-2.0 | [https://github.com/apache/echarts](https://github.com/apache/echarts) |
| elkjs | 0.9.3 | EPL-2.0 | [https://github.com/kieler/elkjs](https://github.com/kieler/elkjs) |
| end-of-stream | 1.4.5 | MIT | [https://github.com/mafintosh/end-of-stream](https://github.com/mafintosh/end-of-stream) |
| es-abstract | 1.24.2 | MIT | [https://github.com/ljharb/es-abstract](https://github.com/ljharb/es-abstract) |
| es-abstract-get | 1.0.0 | MIT | [https://github.com/ljharb/es-abstract-get](https://github.com/ljharb/es-abstract-get) |
| es-define-property | 1.0.1 | MIT | [https://github.com/ljharb/es-define-property](https://github.com/ljharb/es-define-property) |
| es-errors | 1.3.0 | MIT | [https://github.com/ljharb/es-errors](https://github.com/ljharb/es-errors) |
| es-object-atoms | 1.1.2 | MIT | [https://github.com/ljharb/es-object-atoms](https://github.com/ljharb/es-object-atoms) |
| es-set-tostringtag | 2.1.0 | MIT | [https://github.com/es-shims/es-set-tostringtag](https://github.com/es-shims/es-set-tostringtag) |
| es-to-primitive | 1.3.4 | MIT | [https://github.com/ljharb/es-to-primitive](https://github.com/ljharb/es-to-primitive) |
| es-toolkit | 1.53.0 | MIT | [https://github.com/toss/es-toolkit](https://github.com/toss/es-toolkit) |
| exceljs | 4.4.0 | MIT | [https://github.com/exceljs/exceljs](https://github.com/exceljs/exceljs) |
| fast-csv | 4.3.6 | MIT | [https://github.com/C2FO/fast-csv](https://github.com/C2FO/fast-csv) |
| fflate | 0.8.3 | MIT | [https://github.com/101arrowz/fflate](https://github.com/101arrowz/fflate) |
| for-each | 0.3.5 | MIT | [https://github.com/Raynos/for-each](https://github.com/Raynos/for-each) |
| fs-constants | 1.0.0 | MIT | [https://github.com/mafintosh/fs-constants](https://github.com/mafintosh/fs-constants) |
| fs.realpath | 1.0.0 | ISC | [https://github.com/isaacs/fs.realpath](https://github.com/isaacs/fs.realpath) |
| fstream | 1.0.12 | ISC | [https://github.com/npm/fstream](https://github.com/npm/fstream) |
| function-bind | 1.1.2 | MIT | [https://github.com/Raynos/function-bind](https://github.com/Raynos/function-bind) |
| function.prototype.name | 1.2.0 | MIT | [https://github.com/es-shims/Function.prototype.name](https://github.com/es-shims/Function.prototype.name) |
| functions-have-names | 1.2.3 | MIT | [https://github.com/inspect-js/functions-have-names](https://github.com/inspect-js/functions-have-names) |
| generator-function | 2.0.1 | MIT | [https://github.com/TimothyGu/generator-function](https://github.com/TimothyGu/generator-function) |
| get-intrinsic | 1.3.0 | MIT | [https://github.com/ljharb/get-intrinsic](https://github.com/ljharb/get-intrinsic) |
| get-proto | 1.0.1 | MIT | [https://github.com/ljharb/get-proto](https://github.com/ljharb/get-proto) |
| get-symbol-description | 1.1.0 | MIT | [https://github.com/inspect-js/get-symbol-description](https://github.com/inspect-js/get-symbol-description) |
| glob | 7.2.3 | ISC | [https://github.com/isaacs/node-glob](https://github.com/isaacs/node-glob) |
| globalthis | 1.0.4 | MIT | [https://github.com/ljharb/System.global](https://github.com/ljharb/System.global) |
| gopd | 1.2.0 | MIT | [https://github.com/ljharb/gopd](https://github.com/ljharb/gopd) |
| graceful-fs | 4.2.11 | ISC | [https://github.com/isaacs/node-graceful-fs](https://github.com/isaacs/node-graceful-fs) |
| hachure-fill | 0.5.2 | MIT | [https://github.com/pshihn/hachure-fill](https://github.com/pshihn/hachure-fill) |
| has-bigints | 1.1.0 | MIT | [https://github.com/ljharb/has-bigints](https://github.com/ljharb/has-bigints) |
| has-property-descriptors | 1.0.2 | MIT | [https://github.com/inspect-js/has-property-descriptors](https://github.com/inspect-js/has-property-descriptors) |
| has-proto | 1.2.0 | MIT | [https://github.com/inspect-js/has-proto](https://github.com/inspect-js/has-proto) |
| has-symbols | 1.1.0 | MIT | [https://github.com/inspect-js/has-symbols](https://github.com/inspect-js/has-symbols) |
| has-tostringtag | 1.0.2 | MIT | [https://github.com/inspect-js/has-tostringtag](https://github.com/inspect-js/has-tostringtag) |
| hasown | 2.0.4 | MIT | [https://github.com/inspect-js/hasOwn](https://github.com/inspect-js/hasOwn) |
| html-parse-stringify | 4.0.1 | MIT | [https://github.com/i18next/html-parse-stringify](https://github.com/i18next/html-parse-stringify) |
| i18next | 26.4.2 | MIT | [https://github.com/i18next/i18next](https://github.com/i18next/i18next) |
| ieee754 | 1.2.1 | BSD-3-Clause | [https://github.com/feross/ieee754](https://github.com/feross/ieee754) |
| immediate | 3.0.6 | MIT | [https://github.com/calvinmetcalf/immediate](https://github.com/calvinmetcalf/immediate) |
| import-meta-resolve | 4.2.0 | MIT | [https://github.com/wooorm/import-meta-resolve](https://github.com/wooorm/import-meta-resolve) |
| inflight | 1.0.6 | ISC | [https://github.com/npm/inflight](https://github.com/npm/inflight) |
| inherits | 2.0.4 | ISC | [https://github.com/isaacs/inherits](https://github.com/isaacs/inherits) |
| internal-slot | 1.1.0 | MIT | [https://github.com/ljharb/internal-slot](https://github.com/ljharb/internal-slot) |
| internmap | 1.0.1 | ISC | [https://github.com/mbostock/internmap](https://github.com/mbostock/internmap) |
| is-array-buffer | 3.0.5 | MIT | [https://github.com/inspect-js/is-array-buffer](https://github.com/inspect-js/is-array-buffer) |
| is-async-function | 2.1.1 | MIT | [https://github.com/inspect-js/is-async-function](https://github.com/inspect-js/is-async-function) |
| is-bigint | 1.1.0 | MIT | [https://github.com/inspect-js/is-bigint](https://github.com/inspect-js/is-bigint) |
| is-boolean-object | 1.2.2 | MIT | [https://github.com/inspect-js/is-boolean-object](https://github.com/inspect-js/is-boolean-object) |
| is-callable | 1.2.7 | MIT | [https://github.com/inspect-js/is-callable](https://github.com/inspect-js/is-callable) |
| is-data-view | 1.0.2 | MIT | [https://github.com/inspect-js/is-data-view](https://github.com/inspect-js/is-data-view) |
| is-date-object | 1.1.0 | MIT | [https://github.com/inspect-js/is-date-object](https://github.com/inspect-js/is-date-object) |
| is-document.all | 1.0.0 | MIT | [https://github.com/inspect-js/is-document.all](https://github.com/inspect-js/is-document.all) |
| is-finalizationregistry | 1.1.1 | MIT | [https://github.com/inspect-js/is-finalizationregistry](https://github.com/inspect-js/is-finalizationregistry) |
| is-generator-function | 1.1.2 | MIT | [https://github.com/inspect-js/is-generator-function](https://github.com/inspect-js/is-generator-function) |
| is-map | 2.0.3 | MIT | [https://github.com/inspect-js/is-map](https://github.com/inspect-js/is-map) |
| is-negative-zero | 2.0.3 | MIT | [https://github.com/inspect-js/is-negative-zero](https://github.com/inspect-js/is-negative-zero) |
| is-number-object | 1.1.1 | MIT | [https://github.com/inspect-js/is-number-object](https://github.com/inspect-js/is-number-object) |
| is-regex | 1.2.1 | MIT | [https://github.com/inspect-js/is-regex](https://github.com/inspect-js/is-regex) |
| is-set | 2.0.3 | MIT | [https://github.com/inspect-js/is-set](https://github.com/inspect-js/is-set) |
| is-shared-array-buffer | 1.0.4 | MIT | [https://github.com/inspect-js/is-shared-array-buffer](https://github.com/inspect-js/is-shared-array-buffer) |
| is-string | 1.1.1 | MIT | [https://github.com/inspect-js/is-string](https://github.com/inspect-js/is-string) |
| is-symbol | 1.1.1 | MIT | [https://github.com/inspect-js/is-symbol](https://github.com/inspect-js/is-symbol) |
| is-typed-array | 1.1.15 | MIT | [https://github.com/inspect-js/is-typed-array](https://github.com/inspect-js/is-typed-array) |
| is-weakmap | 2.0.2 | MIT | [https://github.com/inspect-js/is-weakmap](https://github.com/inspect-js/is-weakmap) |
| is-weakref | 1.1.1 | MIT | [https://github.com/inspect-js/is-weakref](https://github.com/inspect-js/is-weakref) |
| is-weakset | 2.0.4 | MIT | [https://github.com/inspect-js/is-weakset](https://github.com/inspect-js/is-weakset) |
| isarray | 1.0.0 | MIT | [https://github.com/juliangruber/isarray](https://github.com/juliangruber/isarray) |
| isarray | 2.0.5 | MIT | [https://github.com/juliangruber/isarray](https://github.com/juliangruber/isarray) |
| js-tokens | 4.0.0 | MIT | [https://github.com/lydell/js-tokens](https://github.com/lydell/js-tokens) |
| jszip | 3.10.2 | (MIT OR GPL-3.0-or-later) | [https://github.com/Stuk/jszip](https://github.com/Stuk/jszip) |
| katex | 0.19.1 | MIT | [https://github.com/KaTeX/KaTeX](https://github.com/KaTeX/KaTeX) |
| katex | 0.18.11 | MIT | [https://github.com/KaTeX/KaTeX](https://github.com/KaTeX/KaTeX) |
| layout-base | 1.0.2 | MIT | [https://github.com/iVis-at-Bilkent/layout-base](https://github.com/iVis-at-Bilkent/layout-base) |
| layout-base | 2.0.1 | MIT | [https://github.com/iVis-at-Bilkent/layout-base](https://github.com/iVis-at-Bilkent/layout-base) |
| lazystream | 1.0.1 | MIT | [https://github.com/jpommerening/node-lazystream](https://github.com/jpommerening/node-lazystream) |
| lie | 3.3.0 | MIT | [https://github.com/calvinmetcalf/lie](https://github.com/calvinmetcalf/lie) |
| listenercount | 1.0.1 | ISC | [https://github.com/jden/node-listenercount](https://github.com/jden/node-listenercount) |
| lodash-es | 4.18.1 | MIT | [https://github.com/lodash/lodash](https://github.com/lodash/lodash) |
| lodash.defaults | 4.2.0 | MIT | [https://github.com/lodash/lodash](https://github.com/lodash/lodash) |
| lodash.difference | 4.5.0 | MIT | [https://github.com/lodash/lodash](https://github.com/lodash/lodash) |
| lodash.escaperegexp | 4.1.2 | MIT | [https://github.com/lodash/lodash](https://github.com/lodash/lodash) |
| lodash.flatten | 4.4.0 | MIT | [https://github.com/lodash/lodash](https://github.com/lodash/lodash) |
| lodash.groupby | 4.6.0 | MIT | [https://github.com/lodash/lodash](https://github.com/lodash/lodash) |
| lodash.isboolean | 3.0.3 | MIT | [https://github.com/lodash/lodash](https://github.com/lodash/lodash) |
| lodash.isequal | 4.5.0 | MIT | [https://github.com/lodash/lodash](https://github.com/lodash/lodash) |
| lodash.isfunction | 3.0.9 | MIT | [https://github.com/lodash/lodash](https://github.com/lodash/lodash) |
| lodash.isnil | 4.0.0 | MIT | [https://github.com/lodash/lodash](https://github.com/lodash/lodash) |
| lodash.isplainobject | 4.0.6 | MIT | [https://github.com/lodash/lodash](https://github.com/lodash/lodash) |
| lodash.isundefined | 3.0.1 | MIT | [https://github.com/lodash/lodash](https://github.com/lodash/lodash) |
| lodash.union | 4.6.0 | MIT | [https://github.com/lodash/lodash](https://github.com/lodash/lodash) |
| lodash.uniq | 4.5.0 | MIT | [https://github.com/lodash/lodash](https://github.com/lodash/lodash) |
| loose-envify | 1.4.0 | MIT | [https://github.com/zertosh/loose-envify](https://github.com/zertosh/loose-envify) |
| lop | 0.4.2 | BSD-2-Clause | [https://github.com/mwilliamson/lop](https://github.com/mwilliamson/lop) |
| lucide-react | 1.52.0 | ISC | [https://github.com/lucide-icons/lucide](https://github.com/lucide-icons/lucide) |
| mammoth | 1.13.0 | BSD-2-Clause | [https://github.com/mwilliamson/mammoth.js](https://github.com/mwilliamson/mammoth.js) |
| marked | 16.4.2 | MIT | [https://github.com/markedjs/marked](https://github.com/markedjs/marked) |
| math-intrinsics | 1.1.0 | MIT | [https://github.com/es-shims/math-intrinsics](https://github.com/es-shims/math-intrinsics) |
| mermaid | 12.2.0 | MIT | [https://github.com/mermaid-js/mermaid](https://github.com/mermaid-js/mermaid) |
| minimatch | 3.1.5 | ISC | [https://github.com/isaacs/minimatch](https://github.com/isaacs/minimatch) |
| minimatch | 5.1.9 | ISC | [https://github.com/isaacs/minimatch](https://github.com/isaacs/minimatch) |
| minimist | 1.2.8 | MIT | [https://github.com/minimistjs/minimist](https://github.com/minimistjs/minimist) |
| mkdirp | 0.5.6 | MIT | [https://github.com/substack/node-mkdirp](https://github.com/substack/node-mkdirp) |
| normalize-path | 3.0.0 | MIT | [https://github.com/jonschlinkert/normalize-path](https://github.com/jonschlinkert/normalize-path) |
| object-inspect | 1.13.4 | MIT | [https://github.com/inspect-js/object-inspect](https://github.com/inspect-js/object-inspect) |
| object-keys | 1.1.1 | MIT | [https://github.com/ljharb/object-keys](https://github.com/ljharb/object-keys) |
| object.assign | 4.1.7 | MIT | [https://github.com/ljharb/object.assign](https://github.com/ljharb/object.assign) |
| once | 1.4.0 | ISC | [https://github.com/isaacs/once](https://github.com/isaacs/once) |
| option | 0.2.4 | BSD-2-Clause | [https://github.com/mwilliamson/node-options](https://github.com/mwilliamson/node-options) |
| own-keys | 1.0.2 | MIT | [https://github.com/ljharb/own-keys](https://github.com/ljharb/own-keys) |
| pako | 1.0.11 | (MIT AND Zlib) | [https://github.com/nodeca/pako](https://github.com/nodeca/pako) |
| path-data-parser | 0.1.0 | MIT | [https://github.com/pshihn/path-data-parser](https://github.com/pshihn/path-data-parser) |
| path-is-absolute | 1.0.1 | MIT | [https://github.com/sindresorhus/path-is-absolute](https://github.com/sindresorhus/path-is-absolute) |
| pdfjs-dist | 4.10.38 | Apache-2.0 | [https://github.com/mozilla/pdf.js](https://github.com/mozilla/pdf.js) |
| points-on-curve | 0.2.0 | MIT | [https://github.com/pshihn/bezier-points](https://github.com/pshihn/bezier-points) |
| points-on-path | 0.2.1 | MIT | [https://github.com/pshihn/points-on-path](https://github.com/pshihn/points-on-path) |
| possible-typed-array-names | 1.1.0 | MIT | [https://github.com/ljharb/possible-typed-array-names](https://github.com/ljharb/possible-typed-array-names) |
| process-nextick-args | 2.0.1 | MIT | [https://github.com/calvinmetcalf/process-nextick-args](https://github.com/calvinmetcalf/process-nextick-args) |
| react | 18.3.1 | MIT | [https://github.com/facebook/react](https://github.com/facebook/react) |
| react-dom | 18.3.1 | MIT | [https://github.com/facebook/react](https://github.com/facebook/react) |
| react-i18next | 17.0.15 | MIT | [https://github.com/i18next/react-i18next](https://github.com/i18next/react-i18next) |
| react-router | 7.18.4 | MIT | [https://github.com/remix-run/react-router](https://github.com/remix-run/react-router) |
| react-router-dom | 7.18.4 | MIT | [https://github.com/remix-run/react-router](https://github.com/remix-run/react-router) |
| readable-stream | 2.3.8 | MIT | [https://github.com/nodejs/readable-stream](https://github.com/nodejs/readable-stream) |
| readable-stream | 3.6.2 | MIT | [https://github.com/nodejs/readable-stream](https://github.com/nodejs/readable-stream) |
| readdir-glob | 1.1.3 | Apache-2.0 | [https://github.com/Yqnn/node-readdir-glob](https://github.com/Yqnn/node-readdir-glob) |
| reflect.getprototypeof | 1.0.10 | MIT | [https://github.com/es-shims/Reflect.getPrototypeOf](https://github.com/es-shims/Reflect.getPrototypeOf) |
| regexp.prototype.flags | 1.5.4 | MIT | [https://github.com/es-shims/RegExp.prototype.flags](https://github.com/es-shims/RegExp.prototype.flags) |
| rimraf | 2.7.1 | ISC | [https://github.com/isaacs/rimraf](https://github.com/isaacs/rimraf) |
| roughjs | 4.6.6 | MIT | [https://github.com/pshihn/rough](https://github.com/pshihn/rough) |
| safe-array-concat | 1.1.4 | MIT | [https://github.com/ljharb/safe-array-concat](https://github.com/ljharb/safe-array-concat) |
| safe-buffer | 5.1.2 | MIT | [https://github.com/feross/safe-buffer](https://github.com/feross/safe-buffer) |
| safe-push-apply | 1.0.0 | MIT | [https://github.com/ljharb/safe-push-apply](https://github.com/ljharb/safe-push-apply) |
| safe-regex-test | 1.1.0 | MIT | [https://github.com/ljharb/safe-regex-test](https://github.com/ljharb/safe-regex-test) |
| saxes | 5.0.1 | ISC | [https://github.com/lddubeau/saxes](https://github.com/lddubeau/saxes) |
| scheduler | 0.23.2 | MIT | [https://github.com/facebook/react](https://github.com/facebook/react) |
| set-cookie-parser | 2.7.2 | MIT | [https://github.com/nfriedly/set-cookie-parser](https://github.com/nfriedly/set-cookie-parser) |
| set-function-length | 1.2.2 | MIT | [https://github.com/ljharb/set-function-length](https://github.com/ljharb/set-function-length) |
| set-function-name | 2.0.2 | MIT | [https://github.com/ljharb/set-function-name](https://github.com/ljharb/set-function-name) |
| set-proto | 1.0.0 | MIT | [https://github.com/ljharb/set-proto](https://github.com/ljharb/set-proto) |
| setimmediate | 1.0.5 | MIT | [https://github.com/YuzuJS/setImmediate](https://github.com/YuzuJS/setImmediate) |
| side-channel | 1.1.1 | MIT | [https://github.com/ljharb/side-channel](https://github.com/ljharb/side-channel) |
| side-channel-list | 1.0.1 | MIT | [https://github.com/ljharb/side-channel-list](https://github.com/ljharb/side-channel-list) |
| side-channel-map | 1.0.1 | MIT | [https://github.com/ljharb/side-channel-map](https://github.com/ljharb/side-channel-map) |
| side-channel-weakmap | 1.0.2 | MIT | [https://github.com/ljharb/side-channel-weakmap](https://github.com/ljharb/side-channel-weakmap) |
| sprintf-js | 1.0.3 | BSD-3-Clause | [https://github.com/alexei/sprintf.js](https://github.com/alexei/sprintf.js) |
| stop-iteration-iterator | 1.1.0 | MIT | [https://github.com/ljharb/stop-iteration-iterator](https://github.com/ljharb/stop-iteration-iterator) |
| string_decoder | 1.1.1 | MIT | [https://github.com/nodejs/string_decoder](https://github.com/nodejs/string_decoder) |
| string.prototype.trim | 1.2.11 | MIT | [https://github.com/es-shims/String.prototype.trim](https://github.com/es-shims/String.prototype.trim) |
| string.prototype.trimend | 1.0.10 | MIT | [https://github.com/es-shims/String.prototype.trimEnd](https://github.com/es-shims/String.prototype.trimEnd) |
| string.prototype.trimstart | 1.0.8 | MIT | [https://github.com/es-shims/String.prototype.trimStart](https://github.com/es-shims/String.prototype.trimStart) |
| stylis | 4.4.0 | MIT | [https://github.com/thysultan/stylis.js](https://github.com/thysultan/stylis.js) |
| tar-stream | 2.2.0 | MIT | [https://github.com/mafintosh/tar-stream](https://github.com/mafintosh/tar-stream) |
| tinyexec | 1.3.1 | MIT | [https://github.com/tinylibs/tinyexec](https://github.com/tinylibs/tinyexec) |
| tmp | 0.2.7 | MIT | [https://github.com/raszi/node-tmp](https://github.com/raszi/node-tmp) |
| traverse | 0.3.10 | MIT | [https://github.com/ljharb/js-traverse](https://github.com/ljharb/js-traverse) |
| turndown | 7.2.4 | MIT | [https://github.com/mixmark-io/turndown](https://github.com/mixmark-io/turndown) |
| typed-array-buffer | 1.0.3 | MIT | [https://github.com/inspect-js/typed-array-buffer](https://github.com/inspect-js/typed-array-buffer) |
| typed-array-byte-length | 1.0.3 | MIT | [https://github.com/inspect-js/typed-array-byte-length](https://github.com/inspect-js/typed-array-byte-length) |
| typed-array-byte-offset | 1.0.5 | MIT | [https://github.com/inspect-js/typed-array-byte-offset](https://github.com/inspect-js/typed-array-byte-offset) |
| typed-array-length | 1.0.8 | MIT | [https://github.com/inspect-js/typed-array-length](https://github.com/inspect-js/typed-array-length) |
| typedarray.prototype.slice | 1.0.6 | MIT | [https://github.com/es-shims/TypedArray.prototype.slice](https://github.com/es-shims/TypedArray.prototype.slice) |
| unbox-primitive | 1.1.0 | MIT | [https://github.com/ljharb/unbox-primitive](https://github.com/ljharb/unbox-primitive) |
| underscore | 1.13.8 | MIT | [https://github.com/jashkenas/underscore](https://github.com/jashkenas/underscore) |
| unzipper | 0.10.14 | MIT | [https://github.com/ZJONSSON/node-unzipper](https://github.com/ZJONSSON/node-unzipper) |
| use-sync-external-store | 1.7.0 | MIT | [https://github.com/react/react](https://github.com/react/react) |
| util-deprecate | 1.0.2 | MIT | [https://github.com/TooTallNate/util-deprecate](https://github.com/TooTallNate/util-deprecate) |
| uuid | 14.0.3 | MIT | [https://github.com/uuidjs/uuid](https://github.com/uuidjs/uuid) |
| uuid | 8.3.2 | MIT | [https://github.com/uuidjs/uuid](https://github.com/uuidjs/uuid) |
| which-boxed-primitive | 1.1.1 | MIT | [https://github.com/inspect-js/which-boxed-primitive](https://github.com/inspect-js/which-boxed-primitive) |
| which-builtin-type | 1.2.1 | MIT | [https://github.com/inspect-js/which-builtin-type](https://github.com/inspect-js/which-builtin-type) |
| which-collection | 1.0.2 | MIT | [https://github.com/inspect-js/which-collection](https://github.com/inspect-js/which-collection) |
| which-typed-array | 1.1.24 | MIT | [https://github.com/inspect-js/which-typed-array](https://github.com/inspect-js/which-typed-array) |
| wrappy | 1.0.2 | ISC | [https://github.com/npm/wrappy](https://github.com/npm/wrappy) |
| xmlbuilder | 10.1.1 | MIT | [https://github.com/oozcitak/xmlbuilder-js](https://github.com/oozcitak/xmlbuilder-js) |
| xmlchars | 2.2.0 | MIT | [https://github.com/lddubeau/xmlchars](https://github.com/lddubeau/xmlchars) |
| zip-stream | 4.1.1 | MIT | [https://github.com/archiverjs/node-zip-stream](https://github.com/archiverjs/node-zip-stream) |
| zod | 3.25.76 | MIT | [https://github.com/colinhacks/zod](https://github.com/colinhacks/zod) |
| zrender | 6.1.0 | BSD-3-Clause | [https://github.com/ecomfe/zrender](https://github.com/ecomfe/zrender) |

> 如果你认为某个依赖的许可证需要额外声明或调整分发方式，请通过 Issue 或 SECURITY.md 中的联系方式告知。
