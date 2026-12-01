// HTML documents of the agents (plan « Documents des agents », client/src/documentsview.ts): the page that shows one,
// `/__viewer/doc.html` on the PREVIEW origin, never the app's. The app's pane frames it with `sandbox="allow-scripts"`
// (no allow-same-origin, forms, popups, modals nor top navigation) and the response carries DOC_CSP, whose `sandbox`
// directive makes the page an opaque origin even if it is opened any other way: no cookie, storage, service worker nor
// DOM of the preview origin or the app. The document's own scripts and styles run (inline only), but nothing loads or
// connects from outside: no fetch, XHR, WebSocket, image, font, frame, form nor worker URL. Contract with the app: the
// page (./doc.ts, inlined by scripts/build-client.ts) posts DOC_READY to its parent, the app answers once with the
// document's text, the page writes it over itself. Residual, known: a script of the document can still navigate its
// own frame (a link, `location`) or open a WebRTC peer; the frame holds nothing but that document's text.
// infra/app.ts serves DOC_CSP on that path (CloudFront behaviour `/__viewer/doc.html`); test/ui-render.py reads it here.

/** One literal string (test/ui-render.py extracts it with a regex). */
export const DOC_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; worker-src 'none'; form-action 'none'; base-uri 'none'; sandbox allow-scripts";

/** Path of the page on the preview origin. */
export const DOC_PATH = '/__viewer/doc.html';

/** Sandbox of the app's iframe (the CSP repeats it on the response). */
export const DOC_SANDBOX = 'allow-scripts';

export type DocReady = { bd: 1; type: 'doc.ready' };
export type DocText = { bd: 1; type: 'doc.text'; html: string };
export const DOC_READY: DocReady = { bd: 1, type: 'doc.ready' };

export const isDocReady = (x: unknown): x is DocReady => !!x && typeof x === 'object' && (x as DocReady).bd === 1 && (x as DocReady).type === 'doc.ready';
export const isDocText = (x: unknown): x is DocText => !!x && typeof x === 'object' && (x as DocText).bd === 1
  && (x as DocText).type === 'doc.text' && typeof (x as DocText).html === 'string';
