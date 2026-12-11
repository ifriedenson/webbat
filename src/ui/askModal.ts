import { App, Modal } from "obsidian";

export interface AskOptions {
  title: string;
  body: string;
  confirmText: string;
  cancelText?: string;
  /** Extra choice, shown before Cancel. Called when it is pressed. */
  laterText?: string;
  onConfirm: () => void;
  onCancel?: () => void;
  onLater?: () => void;
  /** Word the question is about, shown in a code style under the body. */
  detail?: string;
}

/**
 * One question with two or three buttons.
 *
 * Obsidian's Notice cannot hold buttons, and a permission prompt has to stay
 * on screen until it is answered, so it is a modal. The page steps aside while
 * a modal is open (see WebBatView.isObscured), so the prompt is never hidden
 * behind the native page view.
 */
export class AskModal extends Modal {
  private readonly options: AskOptions;
  private answered = false;

  constructor(app: App, options: AskOptions) {
    super(app);
    this.options = options;
  }

  override onOpen(): void {
    this.modalEl.addClass("webbat-ask-modal");
    this.titleEl.setText(this.options.title);
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("p", { text: this.options.body });
    if (this.options.detail) {
      contentEl.createEl("p", { cls: "webbat-ask-detail", text: this.options.detail });
    }

    const buttons = contentEl.createDiv({ cls: "webbat-ask-buttons" });
    const confirm = buttons.createEl("button", {
      cls: "mod-cta",
      text: this.options.confirmText,
      attr: { type: "button" },
    });
    confirm.addEventListener("click", () => {
      this.answered = true;
      this.options.onConfirm();
      this.close();
    });
    if (this.options.laterText) {
      const later = buttons.createEl("button", { text: this.options.laterText, attr: { type: "button" } });
      later.addEventListener("click", () => {
        this.answered = true;
        this.options.onLater?.();
        this.close();
      });
    }
    const cancel = buttons.createEl("button", {
      text: this.options.cancelText ?? "Cancel",
      attr: { type: "button" },
    });
    cancel.addEventListener("click", () => {
      this.answered = true;
      this.options.onCancel?.();
      this.close();
    });
    confirm.focus();
  }

  override onClose(): void {
    this.contentEl.empty();
    // Closing with Escape or the window cross means "no".
    if (!this.answered) this.options.onCancel?.();
  }
}
