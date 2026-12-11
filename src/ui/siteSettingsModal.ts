import { App, Modal, Notice, Setting } from "obsidian";
import { EMPTY_RULES, describeRules, type RuleFlag } from "../core/siteSettings";
import { PLUGIN_NAME } from "../constants";
import type { SiteRules } from "../types";

export interface SiteSettingsOptions {
  host: string;
  rules: SiteRules;
  onSave: (rules: SiteRules) => void;
  onForget: () => void;
}

const FLAGS: Array<{ key: RuleFlag; name: string; desc: string }> = [
  {
    key: "blockImages",
    name: "Block images",
    desc: "Pictures and videos are not requested from this site. Their space stays empty.",
  },
  {
    key: "blockScripts",
    name: "Block scripts",
    desc: "The site's JavaScript is refused. Many pages show only their static text then.",
  },
  {
    key: "blockCookies",
    name: "Block cookies",
    desc: "Cookies are not sent to this site and its cookies are dropped, so logins do not stick.",
  },
  {
    key: "blockAutoplay",
    name: "Block autoplay",
    desc: "Sound and video do not start on their own; the page's own play buttons still work.",
  },
  {
    key: "dark",
    name: "Force dark",
    desc: "This site always uses the night-mode colour filter, whatever the global switch says.",
  },
];

/** Overrides for one host. Each toggle saves at once, so there is nothing to submit. */
export class SiteSettingsModal extends Modal {
  private readonly options: SiteSettingsOptions;
  private rules: SiteRules;

  constructor(app: App, options: SiteSettingsOptions) {
    super(app);
    this.options = options;
    this.rules = { ...EMPTY_RULES, ...options.rules };
  }

  override onOpen(): void {
    this.modalEl.addClass("webbat-site-modal");
    this.titleEl.setText(`Site settings: ${this.options.host}`);
    this.render();
  }

  override onClose(): void {
    this.contentEl.empty();
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();
    const summary = contentEl.createEl("p", {
      cls: "setting-item-description",
      text: `Applies to every page on ${this.options.host}. ${describeRules(this.rules)}.`,
    });

    for (const flag of FLAGS) {
      new Setting(contentEl)
        .setName(flag.name)
        .setDesc(flag.desc)
        .addToggle((toggle) =>
          toggle.setValue(this.rules[flag.key]).onChange((value) => {
            this.rules = { ...this.rules, [flag.key]: value };
            this.options.onSave(this.rules);
            // Update the sentence in place: rebuilding the tab would destroy
            // the switch the user just moved.
            summary.setText(`Applies to every page on ${this.options.host}. ${describeRules(this.rules)}.`);
          }),
        );
    }

    if (this.rules.zoom) {
      new Setting(contentEl)
        .setName("Saved zoom")
        .setDesc(`${Math.round(this.rules.zoom * 100)}% for this site, kept for new tabs.`)
        .addButton((button) =>
          button.setButtonText("Reset").onClick(() => {
            this.rules = { ...this.rules, zoom: 0 };
            this.options.onSave(this.rules);
            this.close();
          }),
        );
    }

    const buttons = contentEl.createDiv({ cls: "webbat-modal-buttons" });
    const forget = buttons.createEl("button", { text: "Forget this site", attr: { type: "button" } });
    forget.addEventListener("click", () => {
      this.rules = { ...EMPTY_RULES };
      this.options.onForget();
      new Notice(`${PLUGIN_NAME}: overrides for ${this.options.host} removed.`);
      this.close();
    });
    const close = buttons.createEl("button", { cls: "mod-cta", text: "Done", attr: { type: "button" } });
    close.addEventListener("click", () => this.close());
  }
}
