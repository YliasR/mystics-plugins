// @description Look up slang definitions on Urban Dictionary via /urban
// @version 1.0.0
// @author mystic
// @platform desktop
// @permissions http messages

/*
 * UrbanDictionary - Sunbird plugin for Discord Phoenix
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Ported from Vencord's UrbanDictionary plugin
 * (https://github.com/Vendicated/Vencord, src/plugins/urbanDictionary).
 */

const UD_API_URL = "https://api.urbandictionary.com/v0/define?term=";
const UD_WEB_URL = "https://www.urbandictionary.com/define.php?term=";
const UD_EMBED_COLOR = 0xefff00;
const MAX_CHAT_CHARS = 1950;
const MAX_EMBED_TITLE = 256;
const MAX_EMBED_DESCRIPTION = 3800;
const MAX_EMBED_FIELD = 1020;

const settings = phoenix.settings.define({
    outputMode: {
        type: "select",
        title: "Output mode",
        description: "How Urban Dictionary lookup results are displayed when running /urban",
        options: [
            { value: "local", label: "Local message (only visible to you)" },
            { value: "sheet", label: "Popup sheet (Send / Copy / Open)" },
            { value: "send", label: "Send directly to chat" },
        ],
        default: "local",
    },
});

let alive = true;
const removers = [];

// --- Text & formatting helpers (QuickJS-safe) ---

function effectiveOutputMode() {
    const mode = settings.outputMode;
    if (mode === "local" || mode === "sheet" || mode === "send") return mode;
    return "local";
}

function cleanText(value) {
    if (typeof value !== "string") return "";
    return value.replace(/\r\n?/g, "\n").trim();
}

/**
 * Strips Urban Dictionary [bracket] cross-link markers while keeping the text inside.
 * @param {string | undefined | null} value
 * @returns {string}
 */
function stripBrackets(value) {
    const text = cleanText(value);
    if (!text) return "";
    return text.replace(/[\[\]]/g, "");
}

function truncate(text, maxLen) {
    if (typeof text !== "string" || maxLen <= 0) return "";
    if (text.length <= maxLen) return text;
    if (maxLen === 1) return "…";
    return text.slice(0, maxLen - 1).trimEnd() + "…";
}

function safeHttpUrl(raw) {
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    if (!/^https?:\/\/\S+$/i.test(trimmed)) return null;
    if (trimmed.toLowerCase().startsWith("http://www.urbandictionary.com/")) {
        return "https://" + trimmed.slice(7);
    }
    return trimmed;
}

function parseNonNegativeInt(value) {
    const num = Number(value);
    if (!Number.isFinite(num) || num < 0) return 0;
    return Math.floor(num);
}

function quoteLines(text) {
    return text
        .split("\n")
        .map((line) => (line.trim() ? `> ${line}` : ">"))
        .join("\n");
}

function normalizeEntry(entry, fallbackTerm) {
    const word = stripBrackets(entry?.word) || fallbackTerm;
    const definition = stripBrackets(entry?.definition);
    const example = stripBrackets(entry?.example);
    const author = cleanText(entry?.author) || "Unknown";
    const thumbsUp = parseNonNegativeInt(entry?.thumbs_up);
    const thumbsDown = parseNonNegativeInt(entry?.thumbs_down);
    const permalink = safeHttpUrl(entry?.permalink) || (UD_WEB_URL + encodeURIComponent(word));
    const writtenOn = typeof entry?.written_on === "string" && /^\d{4}-\d{2}-\d{2}T/.test(entry.written_on)
        ? entry.written_on
        : undefined;

    return {
        word,
        definition,
        example,
        author,
        thumbsUp,
        thumbsDown,
        permalink,
        writtenOn,
    };
}

function formatVotesFooter(item) {
    return `👍 ${item.thumbsUp} / 👎 ${item.thumbsDown} · by ${item.author}`;
}

function buildEmbed(item) {
    const embed = {
        title: truncate(item.word, MAX_EMBED_TITLE),
        url: item.permalink,
        description: truncate(item.definition || "No definition text available.", MAX_EMBED_DESCRIPTION),
        color: UD_EMBED_COLOR,
        footer: { text: formatVotesFooter(item) },
    };
    if (item.example) {
        embed.fields = [
            {
                name: "Example",
                value: truncate(item.example, MAX_EMBED_FIELD),
                inline: false,
            },
        ];
    }
    if (item.writtenOn) {
        embed.timestamp = item.writtenOn;
    }
    return embed;
}

function formatPlainText(item) {
    const parts = [
        item.word,
        item.definition || "No definition text available.",
    ];
    if (item.example) {
        parts.push(`Example:\n${item.example}`);
    }
    parts.push(`${formatVotesFooter(item)}\n${item.permalink}`);
    return parts.join("\n\n");
}

function formatChatMessage(item) {
    const header = `**${truncate(item.word, 200)}**`;
    const footer = `${formatVotesFooter(item)}\n<${item.permalink}>`;
    const overhead = header.length + footer.length + 4; // "\n" + "\n\n" + buffer
    const budget = Math.max(120, MAX_CHAT_CHARS - overhead);

    const defRaw = item.definition || "No definition text available.";
    if (!item.example) {
        return `${header}\n${truncate(defRaw, budget)}\n\n${footer}`;
    }

    const examplePrefix = "\n\n*Example:*\n";
    const defBudget = Math.max(80, Math.floor((budget - examplePrefix.length) * 0.72));
    const defText = truncate(defRaw, defBudget);
    const remainingForExample = budget - defText.length - examplePrefix.length;

    if (remainingForExample < 32) {
        return `${header}\n${truncate(defRaw, budget)}\n\n${footer}`;
    }

    const quotedExample = quoteLines(truncate(item.example, remainingForExample));
    const exampleText = quotedExample.length <= remainingForExample
        ? quotedExample
        : truncate(quotedExample, remainingForExample);

    return `${header}\n${defText}${examplePrefix}${exampleText}\n\n${footer}`;
}

// --- UI & output helpers ---

function replyLocal(ctx, text) {
    if (typeof ctx?.reply === "function") {
        ctx.reply(text);
    } else {
        phoenix.ui?.toast?.(text);
    }
}

function showLocalResult(ctx, item) {
    if (ctx?.channelId && typeof phoenix.messages?.addLocal === "function") {
        try {
            phoenix.messages.addLocal(ctx.channelId, "", {
                author: "Urban Dictionary",
                embeds: [buildEmbed(item)],
            });
            return;
        } catch (err) {
            phoenix.log?.warn?.("UrbanDictionary addLocal failed, falling back to reply:", err);
        }
    }
    replyLocal(ctx, formatPlainText(item));
}

function copyText(text, toastMessage) {
    if (typeof phoenix.ui?.copy === "function") {
        phoenix.ui.copy(text);
        phoenix.ui?.toast?.(toastMessage);
    } else {
        phoenix.ui?.toast?.("Clipboard copy is unavailable");
    }
}

function openExternalUrl(url) {
    if (!url) {
        phoenix.ui?.toast?.("No URL available to open");
        return;
    }
    if (typeof phoenix.ui?.openUrl === "function") {
        phoenix.ui.openUrl(url);
        return;
    }
    copyText(url, "Link copied to clipboard");
}

async function showResultSheet(ctx, item) {
    if (typeof phoenix.ui?.showSheet !== "function") {
        showLocalResult(ctx, item);
        return;
    }

    const picked = await phoenix.ui.showSheet({
        title: `Urban Dictionary: ${truncate(item.word, 80)}`,
        text: formatPlainText(item),
        options: ["Send to chat", "Copy", "Open in browser", "Close"],
    });

    if (!alive) return;

    if (picked === 0) {
        return formatChatMessage(item);
    }
    if (picked === 1) {
        copyText(formatPlainText(item), "Definition copied");
        return;
    }
    if (picked === 2) {
        openExternalUrl(item.permalink);
    }
}

// --- API lookup ---

async function fetchTopDefinition(term) {
    const url = UD_API_URL + encodeURIComponent(term);
    const res = await phoenix.fetch(url, {
        method: "GET",
        headers: { Accept: "application/json" },
    });

    if (!alive) return { aborted: true };
    if (!res.ok) {
        return { error: `Urban Dictionary request failed (HTTP ${res.status}).` };
    }

    let data;
    try {
        data = res.json();
    } catch {
        return { error: "Urban Dictionary returned an invalid response." };
    }

    const list = Array.isArray(data?.list) ? data.list : [];
    if (list.length === 0) {
        return { notFound: true };
    }

    const chosen = list.find((entry) => stripBrackets(entry?.definition).length > 0) || list[0];
    return { item: normalizeEntry(chosen, term) };
}

// --- Slash command registration ---

if (typeof phoenix.commands?.register === "function") {
    const remove = phoenix.commands.register({
        name: "urban",
        description: "Look up a term on Urban Dictionary (usage: /urban <term>)",
        options: [
            { name: "term", description: "Term to look up on Urban Dictionary", type: "text", required: true },
        ],
        async execute(args, ctx) {
            const rawTerm = ctx?.options?.term ?? args;
            const term = typeof rawTerm === "string" ? rawTerm.trim() : "";
            if (!term) {
                replyLocal(ctx, "Usage: /urban <term>");
                return;
            }

            if (typeof phoenix.fetch !== "function") {
                replyLocal(ctx, "Urban Dictionary requires the http permission (phoenix.fetch is unavailable).");
                return;
            }

            let lookup;
            try {
                lookup = await fetchTopDefinition(term);
            } catch (err) {
                if (!alive) return;
                phoenix.log?.error?.("UrbanDictionary fetch error:", err);
                replyLocal(ctx, `Failed to look up "${term}" on Urban Dictionary.`);
                return;
            }

            if (!alive || lookup.aborted) return;

            if (lookup.error) {
                replyLocal(ctx, lookup.error);
                return;
            }

            if (lookup.notFound || !lookup.item) {
                replyLocal(ctx, `No Urban Dictionary definitions found for "${term}".`);
                return;
            }

            const mode = effectiveOutputMode();
            if (mode === "send") {
                return formatChatMessage(lookup.item);
            }
            if (mode === "sheet") {
                return await showResultSheet(ctx, lookup.item);
            }
            showLocalResult(ctx, lookup.item);
        },
    });
    if (typeof remove === "function") {
        removers.push(remove);
    }
}

phoenix.onUnload(() => {
    alive = false;
    for (const remove of removers.splice(0)) {
        try {
            remove();
        } catch {}
    }
});
