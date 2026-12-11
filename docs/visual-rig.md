# Obsidian visual testing standard

Isaac's rule: no visual claim counts unless the agent ran Obsidian itself, looked at the screen, and checked every screenshot.

## Rig

- Xvfb 21 on a Linux VM, desktop 1280x800, Obsidian 1.15.1 (AppImage or unpacked build), a scratch vault with the plugin under test in `.obsidian/plugins/<id>/`.
- Use the real built `main.js`, `manifest.json`, `styles.css`. Never a stub.
- Enable the plugin in the vault config, or through the UI, before testing.

## Two passes, every time

1. Desktop: 1280x800, `app.isMobile=false`.
2. Phone: 390x844 window, `app.isMobile=true`, which also sets Obsidian's phone layout.

## What to do

- Click through every command, menu item, dialog, pane and button the version touches. Open each dialog, fill it, save it, cancel it.
- Save a PNG at each step to `docs/screenshots/<version>/`, with a name that says the step.
- Open each PNG and look at it. Check: text not clipped, no overlap, no empty pane, no broken icon, no scrollbar over a control, correct dark and light theme, readable on the phone width.
- Capture the console. `console.error` and uncaught exceptions fail the pass. Report warnings.
- Reopen Obsidian and confirm the change persisted on disk.

## Report

- Link the screenshot folder and say which screens were looked at.
- If a screen is wrong, fix it and take the screenshot again. Never ship with a known-wrong screen.
- Say plainly what could not be tested, and why. A 390 px emulated window is not a real phone.

## How WebBat runs it

`npm run visual -- <version>` starts `scripts/visual/run.mjs`. It builds a scratch vault at
`build/visual/vault`, copies the **shipped** files of that version from
`build/release-<version>/` (or downloads them from the GitHub release) into
`.obsidian/plugins/webbat`, starts Obsidian 1.15.1 on the Xvfb display, drives the real UI over the
DevTools protocol and writes one PNG per step to `docs/screenshots/<version>/visual/`. It then
relaunches Obsidian on the same vault to prove the changes reached the disk.

The names are numbered in the order a person would meet them, so the folder reads as a walk through
the version.
