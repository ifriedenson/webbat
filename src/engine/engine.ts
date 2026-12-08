/** Engine contracts shared by the real Chromium engine and the frame fallback. */

import type {
  EngineCapabilities,
  EngineEvent,
  EngineKind,
  PageSnapshot,
  Rect,
} from "../types";

export interface HostOptions {
  partition: string;
  permissions: string[];
  zoom: number;
  devTools: boolean;
}

export interface PageHost {
  readonly id: string;
  load(url: string): void;
  back(): void;
  forward(): void;
  reload(ignoreCache?: boolean): void;
  stop(): void;
  setZoom(zoom: number): number;
  getZoom(): number;
  find(text: string, forward: boolean, findNext: boolean): void;
  stopFind(): void;
  /** Read the page for clipping. Resolves null when the engine cannot read it. */
  snapshot(): Promise<PageSnapshot | null>;
  faviconDataUrl(): string | null;
  setBounds(rect: Rect | null): void;
  /** Only the frame engine needs a DOM container; the Chromium engine ignores this. */
  attach(container: HTMLElement): void;
  focus(): void;
  destroy(): void;
}

export interface BrowserEngine {
  readonly kind: EngineKind;
  readonly label: string;
  readonly capabilities: EngineCapabilities;
  readonly downloadDirectory: string;
  versions(): { electron: string; chromium: string };
  createHost(id: string, options: HostOptions): PageHost | null;
  on(listener: (event: EngineEvent) => void): () => void;
  showItemInFolder(path: string): void;
  openExternal(url: string): void;
  dispose(): void;
}

export type EngineListener = (event: EngineEvent) => void;
