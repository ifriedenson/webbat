export const VIEW_TYPE_WEBBAT = "webbat-browser";

export const PLUGIN_NAME = "WebBat";

/** Where a new tab starts. Rendered by the plugin itself, no network request. */
export const START_URL = "about:blank";

export const DEFAULT_SEARCH_TEMPLATE = "https://duckduckgo.com/?q={query}";

export const DEFAULT_CLIP_FOLDER = "Clippings";

export const DEFAULT_CAPTURE_FOLDER = "Clippings/WebBat captures";

/** Permission names as Chromium reports them. */
export const ALLOWABLE_PERMISSIONS = [
  "media",
  "geolocation",
  "notifications",
  "clipboard-read",
  "clipboard-sanitized-write",
];

/** Human wording for a permission prompt. */
export const PERMISSION_LABELS: Record<string, string> = {
  media: "the camera and the microphone",
  geolocation: "your location",
  notifications: "desktop notifications",
  "clipboard-read": "your clipboard",
  "clipboard-sanitized-write": "your clipboard",
  "display-capture": "your screen",
  "midi": "MIDI devices",
  "hid": "HID devices",
  "serial": "serial ports",
  "usb": "USB devices",
  "window-management": "your windows",
  "idle-detection": "your activity",
};

export const MIN_ZOOM = 0.4;
export const MAX_ZOOM = 3;

export const DEFAULT_PARTITION = "persist:webbat";
