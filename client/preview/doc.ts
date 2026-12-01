// Loader of `/__viewer/doc.html` (contract and isolation: ./docframe.ts). Inlined into the page by
// scripts/build-client.ts (DOC_CSP allows inline scripts only, never a file). Says it is ready to its parent, takes the
// first document text the parent posts, and writes it over itself: the document's own scripts then run in this
// sandboxed page, under the same CSP.
import { DOC_READY, isDocText } from './docframe.ts';

export type DocEntry = true; // lets a test `import type` this file so `tsc -p .` checks it

let done = false;
if (window.parent !== window) {
  window.addEventListener('message', (e) => {
    if (done || e.source !== window.parent || !isDocText(e.data)) return;
    done = true;
    document.open(); document.write(e.data.html); document.close();
  });
  window.parent.postMessage(DOC_READY, '*'); // our origin is opaque and the parent's unknown here: no data in it
}
