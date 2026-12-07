// Chat to Markdown for Obsidian: the part of the integration that only
// Obsidian itself can do. The browser extension writes plain Markdown that
// reads well without this plugin; with it,
//
//   - a page saved with a chat (![[Interactive answer 3bad74e2.html]]) runs
//     in the note, where Obsidian alone shows a file card;
//   - in Live Preview the sync markers are quiet labels, not raw comments;
//   - in reading view the text version of an interactive answer folds
//     under the page that shows the same.
//
// Nothing in the vault is changed: it only draws what the files hold.
// `npm run build` type-checks it and bundles it into main.js.

import { Plugin, Component, setIcon, editorLivePreviewField } from 'obsidian';
import type { App, TFile, MarkdownPostProcessorContext } from 'obsidian';
import { ViewPlugin, Decoration, WidgetType } from '@codemirror/view';
import type { DecorationSet, EditorView, ViewUpdate } from '@codemirror/view';
import { RangeSetBuilder } from '@codemirror/state';

// Obsidian's embed registry and openWithDefaultApp aren't in its public
// typings; these are the parts used here, all of them treated as optional.
interface EmbedContext {
  app: App;
  containerEl: HTMLElement;
}
interface EmbedRegistry {
  registerExtension?: (ext: string, create: (context: EmbedContext, file: TFile) => Component) => void;
  unregisterExtension?: (ext: string) => void;
  isExtensionRegistered?: (ext: string) => boolean;
}
type PrivateApp = App & {
  embedRegistry?: EmbedRegistry;
  openWithDefaultApp?: (path: string) => unknown;
};

// What a page's measurer posts to the note.
interface PageMessage {
  chatToMarkdownPage: string;
  height: unknown;
  blank: unknown;
}
const isPageMessage = (data: unknown): data is PageMessage => typeof data === 'object' && data !== null && 'chatToMarkdownPage' in data;

// ---- saved pages ----

// What the extension writes into the head of every page it saves
// (extension/src/markdown/widget.js WIDGET_MARK).
const PAGE_MARK = /<meta\s+name=["']chattomarkdown-widget["']/i;
// "Todo c9629b2a.html": the name, then the hash the extension adds.
const SAVED_NAME = /^(.*\S)\s+[0-9a-f]{8}$/;
const PAGE_EXTENSIONS = ['html', 'htm'];
// The page's scripts, forms, dialogs and links work, but it gets nothing of
// the app: no same origin (so no vault, no storage, no way to the note around
// it), no top navigation. Links it opens leave through Obsidian like any other.
const SANDBOX = 'allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox';
const MIN_HEIGHT = 120;
const START_HEIGHT = 360;
// As tall as the page is; the cap only stops one that never settles.
const MAX_HEIGHT = 30000;
const MAX_RESIZES = 200;
// A page with nothing to see after this long on screen has drawn nothing
// (its scripts didn't load, or it was saved by a version of the extension
// that couldn't run it).
const EMPTY_AFTER_MS = 6000;

let frameCount = 0;

// Added to the page: tells the note how tall it is and whether there is
// anything to see in it, whenever that changes.
const measurer = (id: string): string => `<script>(function () {
  var last = '';
  function size() {
    var d = document.documentElement, b = document.body;
    var h = Math.ceil(Math.max(d ? d.getBoundingClientRect().height : 0, b ? b.getBoundingClientRect().height : 0, b ? b.scrollHeight : 0));
    var blank = !b || (!(b.innerText || '').trim() && !b.querySelector('canvas, svg, img, video, input, button, select, textarea'));
    var now = h + ':' + blank;
    if (h && now !== last) { last = now; parent.postMessage({ chatToMarkdownPage: ${JSON.stringify(id)}, height: h, blank: blank }, '*'); }
  }
  function watch() {
    try {
      var ro = new ResizeObserver(size);
      ro.observe(document.documentElement);
      if (document.body) ro.observe(document.body);
      new MutationObserver(size).observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    } catch (e) {}
    size();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watch); else watch();
  window.addEventListener('load', size);
  setTimeout(size, 400);
  setTimeout(size, 1500);
})();</` + `script>`;

// The page's own HTML with the measurer at its end.
function framedPage(html: string, id: string): string {
  const at = html.search(/<\/body\s*>/i);
  return at === -1 ? html + measurer(id) : html.slice(0, at) + measurer(id) + html.slice(at);
}

const pageTitle = (file: TFile): string => file.basename.match(SAVED_NAME)?.[1] ?? file.basename;

class PageEmbed extends Component {
  app: PrivateApp;
  containerEl: HTMLElement;
  file: TFile;

  constructor(context: EmbedContext, file: TFile) {
    super();
    this.app = context.app;
    this.containerEl = context.containerEl;
    this.file = file;
  }

  // Called by Obsidian when the embed is drawn.
  async loadFile(): Promise<void> {
    let html: string | null = null;
    try {
      html = await this.app.vault.cachedRead(this.file);
    } catch (e) {
      console.error('[chat-to-markdown] could not read', this.file.path, e);
    }
    // An HTML file that isn't a saved page (one you attached to a chat, or
    // any other in the vault) stays the file card it was.
    if (html == null || !PAGE_MARK.test(html)) return this.card();
    this.page(html);
  }

  open(): void {
    if (typeof this.app.openWithDefaultApp === 'function') this.app.openWithDefaultApp(this.file.path);
    else void this.app.workspace.openLinkText(this.file.path, '', false);
  }

  // Obsidian's own card for a file it can't show.
  card(): void {
    const el = this.containerEl;
    el.empty();
    el.addClasses(['file-embed', 'mod-generic']);
    const title = el.createDiv({ cls: 'file-embed-title' });
    setIcon(title.createSpan({ cls: 'file-embed-icon' }), 'lucide-file');
    title.appendText(` ${this.file.name}`);
    this.registerDomEvent(el, 'click', (e) => {
      e.preventDefault();
      this.open();
    });
  }

  page(html: string): void {
    const el = this.containerEl;
    el.empty();
    el.removeClasses(['file-embed', 'mod-generic']);
    el.addClass('ctm-page');
    const id = `ctm-${++frameCount}`;

    const head = el.createDiv({ cls: 'ctm-page-head' });
    head.createSpan({ cls: 'ctm-page-title', text: pageTitle(this.file) });
    const open = head.createEl('button', { cls: 'clickable-icon ctm-page-open', attr: { 'aria-label': 'Open in your browser', type: 'button' } });
    setIcon(open, 'lucide-external-link');
    this.registerDomEvent(open, 'click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.open();
    });

    const frame = el.createEl('iframe', { cls: 'ctm-page-frame', attr: { sandbox: SANDBOX, title: pageTitle(this.file), loading: 'lazy' } });
    const setHeight = (px: number) => frame.setCssProps({ '--ctm-frame-height': `${px}px` });
    setHeight(START_HEIGHT);
    let resizes = 0;
    // Blank until the page says otherwise (one that never runs says nothing).
    let blank = true;
    let waited = false;
    const settle = () => {
      const empty = waited && blank;
      el.toggleClass('ctm-page-empty', empty);
      if (empty) this.nothingDrawn(el);
      else el.querySelector('.ctm-page-note')?.remove();
    };
    // The note's own window: a note in a pop-out window has its own.
    const win = el.win ?? window;
    this.registerDomEvent(win, 'message', (e: MessageEvent) => {
      const data: unknown = e.data;
      if (e.source !== frame.contentWindow || !isPageMessage(data) || data.chatToMarkdownPage !== id) return;
      if (++resizes > MAX_RESIZES) return;
      blank = Boolean(data.blank);
      setHeight(Math.max(MIN_HEIGHT, Math.min(Number(data.height) || 0, MAX_HEIGHT)));
      settle();
    });
    // Only time on screen counts. A frame loads lazily, so one that is
    // hidden (the editor's copy while the note is in reading view) or off
    // screen hasn't run yet, and isn't judged until it has been seen.
    let timer = 0;
    // The note's window has its own IntersectionObserver (a pop-out window's
    // root is its own document); the DOM typings don't list it on Window.
    const NoteObserver = (win as unknown as { IntersectionObserver: typeof IntersectionObserver }).IntersectionObserver;
    const seen = new NoteObserver((entries) => {
      if (waited) return;
      const visible = entries.some((entry) => entry.isIntersecting);
      win.clearTimeout(timer);
      timer = 0;
      if (visible) {
        timer = win.setTimeout(() => {
          waited = true;
          seen.disconnect();
          settle();
        }, EMPTY_AFTER_MS);
      }
    });
    seen.observe(frame);
    this.register(() => {
      seen.disconnect();
      win.clearTimeout(timer);
    });
    frame.srcdoc = framedPage(html, id);
    // A click inside the note around the page must not open the file.
    this.registerDomEvent(el, 'click', (e) => e.stopPropagation());
  }

  // A page that drew nothing says so, and its text version (an interactive
  // answer has one, right below) is opened in its place.
  nothingDrawn(el: HTMLElement): void {
    if (el.querySelector('.ctm-page-note')) return;
    const note = el.createDiv({ cls: 'ctm-page-note' });
    note.appendText('This page drew nothing here. ');
    const link = note.createEl('a', { text: 'Open it in your browser', href: '#' });
    this.registerDomEvent(link, 'click', (e) => {
      e.preventDefault();
      this.open();
    });
    note.appendText(', or save its chat again with the extension to renew the page.');
    let section = el.closest('.markdown-preview-sizer > div');
    for (let i = 0; section && i < 4; i++) {
      section = section.nextElementSibling;
      const toggle = section?.querySelector<HTMLElement>('.ctm-text-toggle');
      if (!toggle) continue;
      if (toggle.getAttribute('aria-expanded') !== 'true') toggle.click();
      break;
    }
  }
}

// ---- the sync markers, while editing ----

// A line that is one of the extension's markers, and what to show for it.
interface Marker {
  test: RegExp;
  kind: string;
  text: string;
}
const MARKERS: Marker[] = [
  { test: /^<!-- chattomarkdown:start\b.*-->\s*$/, kind: 'start', text: 'Saved chat · kept up to date by Chat to Markdown · your own notes go above or below' },
  { test: /^<!-- chattomarkdown:end -->\s*$/, kind: 'end', text: 'End of the saved chat' },
  { test: /^<!-- chattomarkdown:daily:start -->\s*$/, kind: 'start', text: 'AI chats of the day · kept up to date by Chat to Markdown' },
  { test: /^<!-- chattomarkdown:daily:end -->\s*$/, kind: 'end', text: 'End of the day’s AI chats' },
  { test: /^<!-- chattomarkdown:index:start\b.*-->\s*$/, kind: 'start', text: 'All saved chats · kept up to date by Chat to Markdown · your own notes go above or below' },
  { test: /^<!-- chattomarkdown:index:end -->\s*$/, kind: 'end', text: 'End of the list' },
  { test: /^%%ctm:text%%\s*$/, kind: 'text', text: 'Text version of the answer above' },
  { test: /^%%\/ctm:text%%\s*$/, kind: 'text-end', text: 'End of the text version' },
];
const markerOf = (line: string): Marker | null => (line.length > 300 || (line[0] !== '<' && line[0] !== '%') ? null : MARKERS.find((m) => m.test.test(line)) ?? null);

class MarkerLabel extends WidgetType {
  marker: Marker;

  constructor(marker: Marker) {
    super();
    this.marker = marker;
  }
  eq(other: MarkerLabel): boolean {
    return other.marker === this.marker;
  }
  toDOM(): HTMLElement {
    return createSpan({ cls: ['ctm-marker', `ctm-marker-${this.marker.kind}`], text: this.marker.text });
  }
  ignoreEvent(): boolean {
    return false;
  }
}

// Each marker line in view becomes its label, unless the cursor is on it
// (then it is the text it is, to be edited or removed like any other).
function markerDecorations(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  if (!view.state.field(editorLivePreviewField, false)) return builder.finish();
  const { doc, selection } = view.state;
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to; ) {
      const line = doc.lineAt(pos);
      const marker = markerOf(line.text);
      if (marker && line.length && !selection.ranges.some((r) => r.from <= line.to && r.to >= line.from)) {
        builder.add(line.from, line.to, Decoration.replace({ widget: new MarkerLabel(marker) }));
      }
      pos = line.to + 1;
    }
  }
  return builder.finish();
}

const markerLabels = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = markerDecorations(view);
    }
    update(update: ViewUpdate): void {
      if (update.docChanged || update.viewportChanged || update.selectionSet || update.startState.field(editorLivePreviewField, false) !== update.state.field(editorLivePreviewField, false)) {
        this.decorations = markerDecorations(update.view);
      }
    }
  },
  { decorations: (value) => value.decorations },
);

// ---- the text version, while reading ----

// The lines of a note that lie inside a text version: [[first, last]], the
// marker lines included.
function textVersionRanges(lines: string[]): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  let start = -1;
  let fence: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const mark = lines[i].match(/^\s*(`{3,}|~{3,})/)?.[1];
    if (mark) {
      if (!fence) fence = mark;
      else if (mark[0] === fence[0] && mark.length >= fence.length && !lines[i].trim().slice(mark.length)) fence = null;
      continue;
    }
    if (fence) continue;
    if (/^%%ctm:text%%\s*$/.test(lines[i])) start = i;
    else if (/^%%\/ctm:text%%\s*$/.test(lines[i]) && start !== -1) {
      ranges.push([start, i]);
      start = -1;
    }
  }
  return ranges;
}

// The text versions the reader opened: "<view>:<note>:<which one in it>"
// (a view keeps its id from one note to the next).
// Sections are drawn as they scroll into view, so one drawn later asks here.
const openTexts = new Set<string>();

// A section of the reading view that belongs to a text version is folded;
// the one its opening marker stands in carries the switch. Only when the
// page before it is there to be shown in its place.
function foldTextVersion(el: HTMLElement, ctx: MarkdownPostProcessorContext): void {
  const info = ctx.getSectionInfo(el);
  if (!info) return;
  const lines = info.text.split('\n');
  const ranges = textVersionRanges(lines);
  const index = ranges.findIndex(([first, last]) => info.lineStart >= first && info.lineEnd <= last);
  if (index === -1) return;
  const [first] = ranges[index];
  // The page it is the text of: the embed in the lines just above.
  let above = first - 1;
  while (above >= 0 && !lines[above].trim()) above--;
  if (above < 0 || !/^!\[\[[^\]\n]+\.html?(?:\|[^\]\n]*)?\]\]\s*$/i.test(lines[above])) return;
  const key = `${ctx.docId}:${ctx.sourcePath}:${index}`;
  el.addClass('ctm-text-version');
  el.dataset.ctmText = key;
  el.toggleClass('ctm-text-open', openTexts.has(key));
  if (info.lineStart !== first) return;
  const toggle = el.createEl('button', { cls: 'ctm-text-toggle', attr: { type: 'button' } });
  const show = (open: boolean) => {
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setText(open ? 'Hide the text version' : 'Show the text version of this answer');
  };
  show(openTexts.has(key));
  toggle.addEventListener('click', () => {
    const open = !openTexts.has(key);
    if (open) openTexts.add(key);
    else openTexts.delete(key);
    show(open);
    for (const section of toggle.ownerDocument.querySelectorAll<HTMLElement>('.ctm-text-version')) {
      if (section.dataset.ctmText === key) section.toggleClass('ctm-text-open', open);
    }
  });
}

// ---- the plugin ----

export default class ChatToMarkdownPlugin extends Plugin {
  registered: string[] = [];

  onload(): void {
    // Embeds of file types Obsidian doesn't show are drawn by whoever
    // registers for them; not part of the public API, so asked for carefully.
    const registry = (this.app as PrivateApp).embedRegistry;
    this.registered = [];
    if (registry?.registerExtension && registry.isExtensionRegistered) {
      for (const ext of PAGE_EXTENSIONS) {
        // Another plugin shows HTML files already: left to it.
        if (registry.isExtensionRegistered(ext)) continue;
        registry.registerExtension(ext, (context, file) => new PageEmbed(context, file));
        this.registered.push(ext);
      }
    }
    // If none was registered (an Obsidian without the registry, or another
    // plugin showing HTML files), saved pages stay file cards; the rest works.

    this.registerEditorExtension(markerLabels);
    this.registerMarkdownPostProcessor(foldTextVersion);
  }

  onunload(): void {
    const registry = (this.app as PrivateApp).embedRegistry;
    for (const ext of this.registered) registry?.unregisterExtension?.(ext);
  }
}
