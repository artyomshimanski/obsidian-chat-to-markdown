# Chat to Markdown for Obsidian

A companion to the [Chat to Markdown](https://chattomarkdown.com) browser extension, for vaults it saves AI chats into. The extension writes plain Markdown that reads well without this plugin; the plugin adds what only Obsidian itself can do.

- **Saved pages run in the note.** A page saved with a chat (an interactive ChatGPT answer, a Claude artifact, a dashboard) is embedded as `![[Name 1a2b3c4d.html]]`. Obsidian alone shows a file card for it; with the plugin the page runs in place, as tall as it is, with a button to open it in your browser. Other HTML files in the vault stay the cards they were.
- **Quiet sync markers while you edit.** In Live Preview the `<!-- chattomarkdown:start … -->` and `<!-- chattomarkdown:end -->` comments, and the `%%ctm:text%%` pair, show as small labels that say what they mark. Put the cursor on one and it is its text again. Source mode is untouched.
- **One answer, not two.** In reading view the text version of an interactive answer folds under the page that shows the same; a button opens it. If the page draws nothing, it says so and the text version opens by itself.

Nothing in the vault is changed: the plugin only draws what the files hold. Switch it off and everything looks as before. It has no settings and no commands.

## How a page runs

A saved page is other people's code (an AI wrote it), so it runs in a sandboxed frame without `allow-same-origin` or top navigation (`allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox`). Its scripts, forms and dialogs work, and links open in your browser, but the page gets an opaque origin: no access to the vault, to Obsidian, to storage or to the note around it, and no way to navigate the app.

## Disclosures

- **Network use.** The plugin itself makes no network requests and sends nothing anywhere. A saved page runs as it was saved: most carry their own scripts, but if a page refers to something on the web (for example a Google Fonts stylesheet or an image), the frame loads it, as a browser would when you open the file.
- **Payment.** The plugin is free and works on any file the extension saved. The Chat to Markdown browser extension that saves those files has a free plan with a chat limit and a paid Pro plan for your whole history.
- **No account, no telemetry, no ads.** Nothing is collected.
- **Files.** It only reads `.html` files you embed in a note, through Obsidian's vault API. It reads nothing outside the vault.

## Install

From Obsidian: Settings → Community plugins → Browse, search for **Chat to Markdown**, install and enable it.

By hand: copy `main.js`, `manifest.json` and `styles.css` from the [latest release](../../releases/latest) into `<your vault>/<config folder>/plugins/chat-to-markdown/` (the config folder is `.obsidian` unless you changed it), then enable the plugin under Settings → Community plugins.

## Build

```bash
npm install
npm run build   # type-checks and writes main.js
npm run lint    # Obsidian's eslint rules
```

The source is TypeScript in `src/main.ts`; `npm run build` type-checks it and bundles it into `main.js`. Releases are built by the workflow in `.github/workflows/release.yml` when a tag matching the version in `manifest.json` is pushed.

## Notes

- Drawing `.html` embeds uses Obsidian's embed registry, which is not part of its public plugin API. If a future Obsidian drops it, saved pages go back to file cards and the rest keeps working.
- If another plugin already shows HTML files, this one leaves them to it.

## License

[MIT](LICENSE)
