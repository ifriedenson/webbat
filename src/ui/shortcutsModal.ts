import { Modal } from "obsidian";
import { PLUGIN_NAME } from "../constants";

export interface ShortcutRow {
  keys: string;
  action: string;
}

/**
 * The keyboard shortcuts WebBat registers, and how to change them.
 *
 * A plugin cannot take a key from Obsidian: the command is registered and
 * Obsidian's own hotkey editor decides the binding. The list below is the
 * default the plugin asks for, which Obsidian applies when the key is free.
 */
export const SHORTCUTS: ShortcutRow[] = [
  { keys: "Mod+Shift+F", action: "Find in page" },
  { keys: "Mod+Shift+L", action: "Save this page to the reading list" },
  { keys: "Mod+Shift+O", action: "Tab overview" },
  { keys: "Mod+Shift+G", action: "Tab groups" },
  { keys: "Mod+Shift+B", action: "Bookmark this page" },
  { keys: "Mod+Shift+H", action: "History" },
  { keys: "Mod+Shift+J", action: "Downloads" },
  { keys: "Mod+Shift+R", action: "Reader mode" },
  { keys: "Mod+Shift+D", action: "Night mode for this page" },
  { keys: "Mod+Shift+M", action: "Copy the page as Markdown" },
  { keys: "Mod+Shift+P", action: "New private tab" },
  { keys: "Mod+Shift+U", action: "Focus the address bar" },
];

export class ShortcutsModal extends Modal {
  override onOpen(): void {
    this.modalEl.addClass("webbat-shortcuts-modal");
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h2", { text: `${PLUGIN_NAME} keyboard shortcuts` });
    contentEl.createEl("p", {
      cls: "setting-item-description",
      text:
        "Mod is Command on macOS and Ctrl elsewhere. Obsidian applies a default only when the key is free; change any of them in Settings → Hotkeys, under the WebBat commands.",
    });
    const table = contentEl.createEl("table", { cls: "webbat-shortcuts-table" });
    const head = table.createEl("thead").createEl("tr");
    head.createEl("th", { text: "Keys" });
    head.createEl("th", { text: "Action" });
    const body = table.createEl("tbody");
    for (const row of SHORTCUTS) {
      const tr = body.createEl("tr");
      tr.createEl("td").createEl("kbd", { text: row.keys });
      tr.createEl("td", { text: row.action });
    }
  }

  override onClose(): void {
    this.contentEl.empty();
  }
}
