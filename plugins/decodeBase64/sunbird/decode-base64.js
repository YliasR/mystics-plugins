// @description Decodes Base64 strings from messages and provides /b64encode and /b64decode slash commands
// @version 1.0.0
// @author mystic
// @platform desktop

/*
 * DecodeBase64 (+ Encode) - Sunbird plugin for Discord Phoenix
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Ported from Equicord's DecodeBase64 plugin (src/equicordplugins/baseDecoder),
 * extended with UTF-8 safe pure-JS Base64 encoding and /b64encode + /b64decode
 * slash commands for Sunbird's QuickJS runtime.
 */

const B64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_ALPHABET.length; i++) {
    B64_LOOKUP[B64_ALPHABET.charCodeAt(i)] = i;
}
// URL-safe Base64 aliases
B64_LOOKUP["-".charCodeAt(0)] = 62;
B64_LOOKUP["_".charCodeAt(0)] = 63;

const LONG_DECODE_CHARS = 400;
const LONG_DECODE_LINES = 8;
const MAX_INDIVIDUAL_COPY_OPTIONS = 8;

const settings = phoenix.settings.define({
    minLength: {
        type: "number",
        title: "Minimum Base64 length",
        description: "Minimum token length to detect as Base64 in messages (default 8)",
        default: 8,
    },
    encodeAction: {
        type: "select",
        title: "/b64encode output action",
        description: "What /b64encode does with the encoded Base64 output",
        options: [
            { value: "send", label: "Send in chat" },
            { value: "copy", label: "Copy to clipboard" },
            { value: "local", label: "Show locally" },
        ],
        default: "send",
    },
    autoCopyOnDecode: {
        type: "switch",
        title: "Auto-copy on decode",
        description: "Automatically copy decoded Base64 output when opening the sheet",
        default: false,
    },
});

// --- Pure-JS UTF-8 <-> Base64 helpers (QuickJS-safe) ---

/**
 * Encodes a JavaScript UTF-16 string into UTF-8 bytes.
 * @param {string} str
 * @returns {Uint8Array}
 */
function utf8Encode(str) {
    const out = [];
    for (let i = 0; i < str.length; i++) {
        let cp = str.charCodeAt(i);
        if (cp >= 0xD800 && cp <= 0xDBFF) {
            if (i + 1 < str.length) {
                const lo = str.charCodeAt(i + 1);
                if (lo >= 0xDC00 && lo <= 0xDFFF) {
                    cp = 0x10000 + ((cp - 0xD800) << 10) + (lo - 0xDC00);
                    i++;
                } else {
                    cp = 0xFFFD;
                }
            } else {
                cp = 0xFFFD;
            }
        } else if (cp >= 0xDC00 && cp <= 0xDFFF) {
            cp = 0xFFFD;
        }

        if (cp <= 0x7F) {
            out.push(cp);
        } else if (cp <= 0x7FF) {
            out.push(0xC0 | (cp >> 6), 0x80 | (cp & 0x3F));
        } else if (cp <= 0xFFFF) {
            out.push(
                0xE0 | (cp >> 12),
                0x80 | ((cp >> 6) & 0x3F),
                0x80 | (cp & 0x3F)
            );
        } else {
            out.push(
                0xF0 | (cp >> 18),
                0x80 | ((cp >> 12) & 0x3F),
                0x80 | ((cp >> 6) & 0x3F),
                0x80 | (cp & 0x3F)
            );
        }
    }
    return new Uint8Array(out);
}

/**
 * Strictly decodes UTF-8 bytes into a JavaScript string.
 * Returns null if the byte sequence contains invalid UTF-8.
 * @param {Uint8Array} bytes
 * @returns {string | null}
 */
function utf8Decode(bytes) {
    const chunks = [];
    let current = "";
    let i = 0;
    const len = bytes.length;

    while (i < len) {
        const b0 = bytes[i++];
        let cp;

        if (b0 <= 0x7F) {
            cp = b0;
        } else if (b0 >= 0xC2 && b0 <= 0xDF) {
            if (i >= len) return null;
            const b1 = bytes[i++];
            if ((b1 & 0xC0) !== 0x80) return null;
            cp = ((b0 & 0x1F) << 6) | (b1 & 0x3F);
        } else if (b0 >= 0xE0 && b0 <= 0xEF) {
            if (i + 1 >= len) return null;
            const b1 = bytes[i++];
            const b2 = bytes[i++];
            if ((b1 & 0xC0) !== 0x80 || (b2 & 0xC0) !== 0x80) return null;
            if (b0 === 0xE0 && b1 < 0xA0) return null; // overlong
            if (b0 === 0xED && b1 >= 0xA0) return null; // UTF-16 surrogate
            cp = ((b0 & 0x0F) << 12) | ((b1 & 0x3F) << 6) | (b2 & 0x3F);
        } else if (b0 >= 0xF0 && b0 <= 0xF4) {
            if (i + 2 >= len) return null;
            const b1 = bytes[i++];
            const b2 = bytes[i++];
            const b3 = bytes[i++];
            if ((b1 & 0xC0) !== 0x80 || (b2 & 0xC0) !== 0x80 || (b3 & 0xC0) !== 0x80) return null;
            if (b0 === 0xF0 && b1 < 0x90) return null; // overlong
            if (b0 === 0xF4 && b1 >= 0x90) return null; // > U+10FFFF
            cp = ((b0 & 0x07) << 18) | ((b1 & 0x3F) << 12) | ((b2 & 0x3F) << 6) | (b3 & 0x3F);
        } else {
            return null;
        }

        if (cp <= 0xFFFF) {
            current += String.fromCharCode(cp);
        } else {
            const offset = cp - 0x10000;
            current += String.fromCharCode(0xD800 | (offset >> 10), 0xDC00 | (offset & 0x3FF));
        }

        if (current.length >= 4096) {
            chunks.push(current);
            current = "";
        }
    }

    if (current) chunks.push(current);
    return chunks.join("");
}

/**
 * Encodes a UTF-8 string into standard padded Base64.
 * @param {string} text
 * @returns {string}
 */
function encodeBase64(text) {
    const bytes = utf8Encode(String(text));
    const len = bytes.length;
    if (len === 0) return "";

    let out = "";
    let i = 0;
    while (i + 2 < len) {
        const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
        out += B64_ALPHABET[(n >> 18) & 63]
            + B64_ALPHABET[(n >> 12) & 63]
            + B64_ALPHABET[(n >> 6) & 63]
            + B64_ALPHABET[n & 63];
        i += 3;
    }

    const rem = len - i;
    if (rem === 1) {
        const n = bytes[i];
        out += B64_ALPHABET[(n >> 2) & 63]
            + B64_ALPHABET[(n & 3) << 4]
            + "==";
    } else if (rem === 2) {
        const n = (bytes[i] << 8) | bytes[i + 1];
        out += B64_ALPHABET[(n >> 10) & 63]
            + B64_ALPHABET[(n >> 4) & 63]
            + B64_ALPHABET[(n & 15) << 2]
            + "=";
    }

    return out;
}

/**
 * Decodes standard or URL-safe Base64 (padded or unpadded) into bytes.
 * Returns null if the input is not valid Base64.
 * @param {string} input
 * @param {{ allowWhitespace?: boolean, strictTrailingBits?: boolean }} [options]
 * @returns {Uint8Array | null}
 */
function decodeBase64ToBytes(input, options) {
    if (typeof input !== "string") return null;
    const allowWhitespace = !!options?.allowWhitespace;
    const strictTrailingBits = !!options?.strictTrailingBits;

    const str = allowWhitespace ? input.replace(/[\r\n\t ]+/g, "") : input;
    const totalLen = str.length;
    if (totalLen === 0) return null;

    let padCount = 0;
    if (str.charCodeAt(totalLen - 1) === 61) {
        padCount = 1;
        if (totalLen >= 2 && str.charCodeAt(totalLen - 2) === 61) {
            padCount = 2;
        }
    }

    if (padCount > 0 && totalLen % 4 !== 0) return null;

    const dataLen = totalLen - padCount;
    if (dataLen === 0) return null;

    const rem = dataLen % 4;
    if (rem === 1) return null;
    if (padCount === 1 && rem !== 3) return null;
    if (padCount === 2 && rem !== 2) return null;

    const outLen = Math.floor(dataLen / 4) * 3 + (rem === 2 ? 1 : rem === 3 ? 2 : 0);
    const out = new Uint8Array(outLen);
    let outIdx = 0;
    let i = 0;

    const fullEnd = dataLen - rem;
    while (i < fullEnd) {
        const c0 = str.charCodeAt(i++);
        const c1 = str.charCodeAt(i++);
        const c2 = str.charCodeAt(i++);
        const c3 = str.charCodeAt(i++);
        if (c0 >= 128 || c1 >= 128 || c2 >= 128 || c3 >= 128) return null;
        const v0 = B64_LOOKUP[c0];
        const v1 = B64_LOOKUP[c1];
        const v2 = B64_LOOKUP[c2];
        const v3 = B64_LOOKUP[c3];
        if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) return null;

        out[outIdx++] = (v0 << 2) | (v1 >> 4);
        out[outIdx++] = ((v1 & 15) << 4) | (v2 >> 2);
        out[outIdx++] = ((v2 & 3) << 6) | v3;
    }

    if (rem === 2) {
        const c0 = str.charCodeAt(i++);
        const c1 = str.charCodeAt(i++);
        if (c0 >= 128 || c1 >= 128) return null;
        const v0 = B64_LOOKUP[c0];
        const v1 = B64_LOOKUP[c1];
        if (v0 < 0 || v1 < 0) return null;
        if (strictTrailingBits && (v1 & 0x0F) !== 0) return null;
        out[outIdx++] = (v0 << 2) | (v1 >> 4);
    } else if (rem === 3) {
        const c0 = str.charCodeAt(i++);
        const c1 = str.charCodeAt(i++);
        const c2 = str.charCodeAt(i++);
        if (c0 >= 128 || c1 >= 128 || c2 >= 128) return null;
        const v0 = B64_LOOKUP[c0];
        const v1 = B64_LOOKUP[c1];
        const v2 = B64_LOOKUP[c2];
        if (v0 < 0 || v1 < 0 || v2 < 0) return null;
        if (strictTrailingBits && (v2 & 0x03) !== 0) return null;
        out[outIdx++] = (v0 << 2) | (v1 >> 4);
        out[outIdx++] = ((v1 & 15) << 4) | (v2 >> 2);
    }

    return out;
}

/**
 * Decodes Base64 into a UTF-8 string, returning null on invalid Base64 or UTF-8.
 * @param {string} input
 * @param {{ allowWhitespace?: boolean, strictTrailingBits?: boolean }} [options]
 * @returns {string | null}
 */
function decodeBase64(input, options) {
    const bytes = decodeBase64ToBytes(input, options);
    if (!bytes) return null;
    return utf8Decode(bytes);
}

// --- Detection heuristic ---

function isPrintableCodePoint(cp) {
    if (cp === 0x09 || cp === 0x0A || cp === 0x0D) return true;
    if (cp >= 0x20 && cp <= 0x7E) return true;
    if (cp < 0xA0) return false;
    if (cp === 0xFFFD) return false;
    if ((cp & 0xFFFE) === 0xFFFE) return false;
    if (cp >= 0xFDD0 && cp <= 0xFDEF) return false;
    return true;
}

function isAcceptableDecodedText(str) {
    if (!str || !str.trim()) return false;
    let total = 0;
    let printable = 0;
    for (let i = 0; i < str.length; i++) {
        const cp = str.codePointAt(i);
        if (cp === undefined) break;
        if (cp > 0xFFFF) i++;
        if (cp === 0) return false; // NUL bytes indicate binary data
        total++;
        if (isPrintableCodePoint(cp)) printable++;
    }
    return total > 0 && (printable / total) >= 0.85;
}

function effectiveMinLength() {
    const raw = Number(settings.minLength);
    if (!Number.isFinite(raw)) return 8;
    return Math.max(4, Math.floor(raw));
}

/**
 * Extracts valid Base64 tokens and their decoded UTF-8 strings from message content.
 * @param {string | undefined | null} content
 * @returns {{ raw: string, decoded: string }[]}
 */
function extractBase64Matches(content) {
    if (typeof content !== "string" || !content) return [];
    const minLen = effectiveMinLength();

    // Strip URLs and Discord angle-bracket markup (mentions, emojis, timestamps, commands)
    let cleaned = content.replace(/\b(?:https?|ftp|discord):\/\/[^\s<>()]+/gi, " ");
    cleaned = cleaned.replace(/\bwww\.[^\s<>()]+/gi, " ");
    cleaned = cleaned.replace(/<(?:@[!&]?|#|a?:[A-Za-z0-9_]+:|t:|\/[A-Za-z0-9_-]+:)[^>]+>/g, " ");

    const tokens = cleaned.split(/\s+/);
    const seen = new Set();
    const matches = [];

    for (const piece of tokens) {
        if (!piece) continue;
        // Strip surrounding non-Base64 punctuation / markdown delimiters
        const token = piece.replace(/^[\s"'`(\[{<*~|.,;:!?]+|[\s"'`)\]}>*~|.,;:!?]+$/g, "");
        if (token.length < minLen) continue;
        if (/^\d+$/.test(token)) continue;
        if (/^[-_+/=]+$/.test(token)) continue;
        if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(token)) continue;

        const hasPadding = token.charCodeAt(token.length - 1) === 61;
        if (hasPadding ? token.length % 4 !== 0 : token.length % 4 === 1) continue;
        if (seen.has(token)) continue;

        const decoded = decodeBase64(token, {
            allowWhitespace: false,
            strictTrailingBits: true,
        });
        if (decoded !== null && isAcceptableDecodedText(decoded)) {
            seen.add(token);
            matches.push({ raw: token, decoded });
        }
    }

    return matches;
}

// --- Sheet & UI helpers ---

function truncateRawLabel(raw) {
    return raw.length > 32 ? `${raw.slice(0, 29)}…` : raw;
}

function formatMultiChunkText(matches) {
    return matches
        .map((m, idx) => `#${idx + 1} (${truncateRawLabel(m.raw)}):\n${m.decoded}`)
        .join("\n\n");
}

function isLongOutput(text) {
    if (text.length > LONG_DECODE_CHARS) return true;
    let lines = 1;
    for (let i = 0; i < text.length; i++) {
        if (text.charCodeAt(i) === 10) {
            lines++;
            if (lines > LONG_DECODE_LINES) return true;
        }
    }
    return false;
}

async function showDecodedMatchesSheet(matches) {
    try {
        if (matches.length === 1) {
            const decoded = matches[0].decoded;
            if (settings.autoCopyOnDecode) {
                phoenix.ui.copy(decoded);
                phoenix.ui.toast("Decoded Base64 copied");
            }
            const picked = await phoenix.ui.showSheet({
                title: "Decoded Base64",
                text: decoded,
                monospace: true,
                options: ["Copy", "Close"],
            });
            if (picked === 0) {
                phoenix.ui.copy(decoded);
                phoenix.ui.toast("Decoded Base64 copied");
            }
            return;
        }

        const allDecoded = matches.map((m) => m.decoded).join("\n");
        if (settings.autoCopyOnDecode) {
            phoenix.ui.copy(allDecoded);
            phoenix.ui.toast(`Copied all ${matches.length} decoded Base64 chunks`);
        }

        const selectableCount = Math.min(matches.length, MAX_INDIVIDUAL_COPY_OPTIONS);
        const options = ["Copy All"];
        for (let i = 0; i < selectableCount; i++) {
            options.push(`Copy #${i + 1}`);
        }
        options.push("Close");

        const picked = await phoenix.ui.showSheet({
            title: `Decoded Base64 (${matches.length} chunks)`,
            text: formatMultiChunkText(matches),
            monospace: true,
            options,
        });

        if (picked === 0) {
            phoenix.ui.copy(allDecoded);
            phoenix.ui.toast(`Copied all ${matches.length} decoded Base64 chunks`);
        } else if (picked >= 1 && picked <= selectableCount) {
            phoenix.ui.copy(matches[picked - 1].decoded);
            phoenix.ui.toast(`Copied chunk #${picked}`);
        }
    } catch (err) {
        phoenix.log.error("DecodeBase64 sheet error:", err);
    }
}

function replyLocal(ctx, text) {
    if (typeof ctx?.reply === "function") {
        ctx.reply(text);
    } else {
        phoenix.ui.toast(text);
    }
}

// --- Message context menu & slash commands ---

const removers = [];

if (typeof phoenix.ui?.addMessageAction === "function") {
    removers.push(
        phoenix.ui.addMessageAction({
            label: "Decode Base64",
            visible(ctx) {
                return extractBase64Matches(ctx?.message?.content).length > 0;
            },
            onPress(ctx) {
                const matches = extractBase64Matches(ctx?.message?.content);
                if (matches.length === 0) {
                    phoenix.ui.toast("No valid Base64 found in this message");
                    return;
                }
                showDecodedMatchesSheet(matches);
            },
        })
    );
}

if (typeof phoenix.commands?.register === "function") {
    removers.push(
        phoenix.commands.register({
            name: "b64encode",
            description: "Encode text to Base64 (usage: /b64encode <text>)",
            options: [
                { name: "text", description: "Text to encode to Base64", type: "text", required: true },
            ],
            execute(args, ctx) {
                const rawInput = ctx?.options?.text ?? args;
                const input = typeof rawInput === "string" ? rawInput.trim() : "";
                if (!input) {
                    replyLocal(ctx, "Usage: /b64encode <text>");
                    return;
                }

                const encoded = encodeBase64(input);
                const action = settings.encodeAction || "send";
                if (action === "send") {
                    return encoded;
                }
                if (action === "copy") {
                    phoenix.ui.copy(encoded);
                    phoenix.ui.toast("Encoded Base64 copied");
                    return;
                }
                replyLocal(ctx, encoded);
            },
        })
    );

    removers.push(
        phoenix.commands.register({
            name: "b64decode",
            description: "Decode a Base64 string locally (usage: /b64decode <base64>)",
            options: [
                { name: "base64", description: "Base64 string to decode", type: "text", required: true },
            ],
            execute(args, ctx) {
                const rawInput = ctx?.options?.base64 ?? args;
                const input = typeof rawInput === "string" ? rawInput.trim() : "";
                if (!input) {
                    replyLocal(ctx, "Usage: /b64decode <base64>");
                    return;
                }

                const decoded = decodeBase64(input, {
                    allowWhitespace: true,
                    strictTrailingBits: false,
                });
                if (decoded === null) {
                    replyLocal(ctx, "Invalid Base64 or non-UTF-8 input.");
                    return;
                }

                if (isLongOutput(decoded) || typeof ctx?.reply !== "function") {
                    showDecodedMatchesSheet([{ raw: input, decoded }]);
                    return;
                }

                if (settings.autoCopyOnDecode) {
                    phoenix.ui.copy(decoded);
                    phoenix.ui.toast("Decoded Base64 copied");
                }
                ctx.reply(decoded);
            },
        })
    );
}

phoenix.onUnload(() => {
    for (const remove of removers) {
        try {
            remove();
        } catch {}
    }
    removers.length = 0;
});
