// @description Displays image attachment filenames, sizes, dimensions and URLs
// @version 1.0.0
// @author mystic
// @platform desktop

/*
 * ImageFilename - Sunbird plugin for Discord Phoenix
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Inspired by Vencord's ImageFilename (Vencord contributors).
 */
const settings = phoenix.settings.define({
    showDimensions: { type: "switch", title: "Show dimensions", default: true },
    showFileSize: { type: "switch", title: "Show file size", default: true },
    showFullUrl: { type: "switch", title: "Show attachment URL", default: false },
});
function bytes(size) {
    if (!Number.isFinite(size) || size < 0) return null;
    if (size < 1000) return `${size} B`;
    return size < 1000000 ? `${(size / 1000).toFixed(1)} KB` : `${(size / 1000000).toFixed(1)} MB`;
}
function clean(value, max) {
    const text = String(value || "").replace(/[\r\n\t]/g, " ");
    return text.length > max ? text.slice(0, max - 1) + "…" : text;
}
let alive = true;
const handle = phoenix.ui.addMessageAccessory({
    placement: "content",
    render(ctx) {
        if (!alive || !Array.isArray(ctx?.message?.attachments)) return null;
        const images = ctx.message.attachments.filter(a => a && (
            (typeof a.content_type === "string" && a.content_type.startsWith("image/")) ||
            /\.(png|jpe?g|webp|gif|avif|bmp)$/i.test(String(a.filename || ""))));
        if (!images.length) return null;
        const lines = images.slice(0, 3).map(a => {
            const details = [];
            const size = bytes(a.size);
            if (settings.showFileSize && size) details.push(size);
            if (settings.showDimensions && Number.isFinite(a.width) && a.width > 0 && Number.isFinite(a.height) && a.height > 0) details.push(`${a.width}×${a.height}`);
            const label = settings.showFullUrl && a.url ? String(a.url).split(/[?#]/)[0] : a.filename || "Unnamed image";
            return `🖼 ${clean(label, 180)}${details.length ? ` (${details.join(" · ")})` : ""}`;
        });
        if (images.length > 3) lines.push(`+${images.length - 3} more images`);
        return { text: lines.join("\n"), color: 0xFF949BA4 };
    },
});
phoenix.onUnload(() => {
    alive = false;
    if (typeof handle === "function") handle(); else handle.remove();
});
