// The Kiln mark: the owner's watermark. Change it here and every place that shows the brand follows.
const FLAME = 'M256 84c18 52 64 96 88 150 12 26 16 52 16 74 0 74-56 128-104 128s-104-54-104-128c0-34 12-62 30-86 4 30 14 52 32 66-6-42-2-92 42-204z';
const CORE = 'M256 262c14 22 26 40 26 68 0 24-12 36-26 36s-26-12-26-36c0-28 12-46 26-68z';
// Small coloured mark (title bar, status bar, sign-in).
export const brandMark = (size = 16) => `<svg class="brand-mark" width="${size}" height="${size}" viewBox="64 64 384 384" aria-hidden="true"><path fill="var(--brand, #E86A2A)" d="${FLAME}"/><path fill="var(--bg-app, #1F1F1F)" d="${CORE}" opacity=".85"/></svg>`;
// Large monochrome letterpress watermark (empty editor, Welcome page), like VS Code's empty-editor logo.
export const brandWatermark = (size = 220) => `<svg class="brand-watermark" width="${size}" height="${size}" viewBox="64 64 384 384" aria-hidden="true"><path fill="currentColor" d="${FLAME}"/><path fill="var(--bg-app, #1F1F1F)" d="${CORE}"/></svg>`;
export const BRAND_NAME = 'Kiln';
