# aico — AI vector-icon generator

Generate SVG icons in one consistent visual identity using OpenRouter (`openai/gpt-5.5`).
The model returns SVG markup as text; you review each candidate live in the browser,
approve/decline/regenerate, build a collection, and export it.

## Run

```bash
bun install
bun start          # opens http://localhost:4317 in your browser
```

`bun run dev` for auto-reload. `PORT=xxxx` to change port. `AICO_NO_OPEN=1` to not open a browser.

## Use

1. **Settings (⚙)** — paste your OpenRouter API key. Model defaults to `openai/gpt-5.5`.
2. **New project** — each project has its own references, identity prompt, and collection.
3. **Identity** — system prompt describing the style (grid, stroke, fill, mood…).
4. **Reference icons** — drop `.svg` files or an IconifyJSON `.json` collection.
   References are sent to the model as SVG source **+** a rendered PNG preview.
5. **Generate** — type a task → review the SVG candidate inline.
   - **Approve** → adds to the collection.
   - **Regenerate with feedback** → decline comment + previous attempt fed back to the model.
6. **Export** — SVG folder (zip) or IconifyJSON collection (`@iconify/tools`).

## Storage

Everything lives in `./data` next to the process (gitignored):

```
data/
  settings.json                 # OpenRouter key, model, temperature, maxRefs
  projects/<slug>/
    project.json                # name + identity prompt
    references/*.svg            # cleaned reference icons
    approved/*.svg              # approved generated icons
```

## Stack

Bun + `Bun.serve` (no build step) · vanilla JS frontend · `@iconify/tools` (import/cleanup/
optimise/export) · `@resvg/resvg-js` (SVG→PNG for image input) · `fflate` (zip export).
Model output is sanitized server-side (scripts/handlers/external refs stripped, validated via
`@iconify/tools`) before it ever reaches the DOM.
