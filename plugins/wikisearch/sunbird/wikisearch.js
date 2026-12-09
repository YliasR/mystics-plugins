// @description Search Wikipedia articles and summaries via /wiki
// @version 1.0.0
// @author mystic
// @platform desktop
// @permissions http messages

/*
 * Wikisearch - Sunbird plugin for Discord Phoenix
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Ported from Vencord's Wikisearch plugin
 * (https://github.com/Vendicated/Vencord, src/plugins/wikisearch).
 */

const WIKIMEDIA_USER_AGENT = "Wikisearch-Sunbird/1.0 (https://github.com/sunbird-tools/sunbird)";
const WIKI_EMBED_COLOR = 0x3366cc;
const DEFAULT_LANGUAGE = "en";
const MAX_CHAT_CHARS = 1950;
const MAX_EMBED_TITLE = 256;
const MAX_EMBED_DESCRIPTION = 3800;

const settings = phoenix.settings.define({
    language: {
        type: "text",
        title: "Wikipedia language",
        description: "Wikipedia language subdomain code (e.g. en, nl, de, fr, simple; default en)",
        default: DEFAULT_LANGUAGE,
    },
    outputMode: {
        type: "select",
        title: "Output mode",
        description: "How Wikipedia lookup results are displayed when running /wiki",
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

// --- Text & URL helpers (QuickJS-safe) ---

function effectiveLanguage() {
    const raw = typeof settings.language === "string" ? settings.language.trim().toLowerCase() : "";
    if (/^[a-z]{2,12}(?:-[a-z0-9]{2,12})*$/.test(raw)) {
        return raw;
    }
    return DEFAULT_LANGUAGE;
}

function effectiveOutputMode() {
    const mode = settings.outputMode;
    if (mode === "local" || mode === "sheet" || mode === "send") return mode;
    return "local";
}

function cleanText(value) {
    if (typeof value !== "string") return "";
    return value.replace(/\r\n?/g, "\n").trim();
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
    return trimmed;
}

function encodeWikiTitle(title) {
    return encodeURIComponent(title.trim().replace(/\s+/g, "_"));
}

function wikimediaHeaders() {
    return {
        "User-Agent": WIKIMEDIA_USER_AGENT,
        Accept: "application/json",
    };
}

function normalizeArticle(data, lang, fallbackTitle, fallbackUrl) {
    const title = cleanText(data?.title) || cleanText(fallbackTitle);
    const description = cleanText(data?.description);
    const extract = cleanText(data?.extract);
    const thumbnailUrl = safeHttpUrl(data?.thumbnail?.source);
    const url = safeHttpUrl(data?.content_urls?.desktop?.page)
        || safeHttpUrl(data?.content_urls?.mobile?.page)
        || safeHttpUrl(fallbackUrl)
        || `https://${lang}.wikipedia.org/wiki/${encodeWikiTitle(title)}`;

    return {
        lang,
        title,
        description,
        extract,
        thumbnailUrl,
        url,
    };
}

function buildEmbed(article) {
    const descParts = [];
    if (article.description) {
        descParts.push(`*${article.description}*`);
    }
    if (article.extract) {
        descParts.push(article.extract);
    }

    const embed = {
        title: truncate(article.title, MAX_EMBED_TITLE),
        url: article.url,
        description: truncate(
            descParts.join("\n\n") || "No summary available.",
            MAX_EMBED_DESCRIPTION
        ),
        color: WIKI_EMBED_COLOR,
        footer: { text: `Wikipedia (${article.lang})` },
    };

    if (article.thumbnailUrl) {
        embed.thumbnail = { url: article.thumbnailUrl };
    }
    return embed;
}

function formatPlainText(article) {
    const parts = [
        article.description ? `${article.title} — ${article.description}` : article.title,
    ];
    if (article.extract) {
        parts.push(article.extract);
    }
    parts.push(article.url);
    return parts.join("\n\n");
}

function formatChatMessage(article) {
    const titlePart = `**${truncate(article.title, 200)}**`;
    const header = article.description
        ? `${titlePart} — *${truncate(article.description, 200)}*`
        : titlePart;
    const footer = `<${article.url}>`;
    const budget = Math.max(120, MAX_CHAT_CHARS - header.length - footer.length - 4);

    if (!article.extract) {
        return `${header}\n\n${footer}`;
    }

    const extract = truncate(article.extract, budget);
    return `${header}\n${extract}\n\n${footer}`;
}

// --- UI & output helpers ---

function replyLocal(ctx, text) {
    if (typeof ctx?.reply === "function") {
        ctx.reply(text);
    } else {
        phoenix.ui?.toast?.(text);
    }
}

function showLocalResult(ctx, article) {
    if (ctx?.channelId && typeof phoenix.messages?.addLocal === "function") {
        try {
            phoenix.messages.addLocal(ctx.channelId, "", {
                author: `Wikipedia (${article.lang})`,
                embeds: [buildEmbed(article)],
            });
            return;
        } catch (err) {
            phoenix.log?.warn?.("Wikisearch addLocal failed, falling back to reply:", err);
        }
    }
    replyLocal(ctx, formatPlainText(article));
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

async function showResultSheet(ctx, article) {
    if (typeof phoenix.ui?.showSheet !== "function") {
        showLocalResult(ctx, article);
        return;
    }

    const picked = await phoenix.ui.showSheet({
        title: `Wikipedia (${article.lang}): ${truncate(article.title, 72)}`,
        text: formatPlainText(article),
        options: ["Send to chat", "Copy", "Open in browser", "Close"],
    });

    if (!alive) return;

    if (picked === 0) {
        return formatChatMessage(article);
    }
    if (picked === 1) {
        copyText(formatPlainText(article), "Wikipedia summary copied");
        return;
    }
    if (picked === 2) {
        openExternalUrl(article.url);
    }
}

// --- Wikipedia REST summary + OpenSearch fallback ---

async function fetchSummaryByTitle(lang, title) {
    const url = `https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeWikiTitle(title)}`;
    const res = await phoenix.fetch(url, {
        method: "GET",
        headers: wikimediaHeaders(),
    });

    if (!alive) return { aborted: true };
    if (res.status === 404) return { notFound: true };
    if (!res.ok) return { error: `Wikipedia request failed (HTTP ${res.status}).` };

    let data;
    try {
        data = res.json();
    } catch {
        return { error: "Wikipedia returned an invalid response." };
    }

    if (!data || typeof data !== "object" || (!cleanText(data.title) && !cleanText(data.extract))) {
        return { notFound: true };
    }

    return { data };
}

async function fetchOpenSearchTopHit(lang, query) {
    const url = `https://${lang}.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(query)}&limit=1&format=json`;
    const res = await phoenix.fetch(url, {
        method: "GET",
        headers: wikimediaHeaders(),
    });

    if (!alive) return { aborted: true };
    if (!res.ok) return { error: `Wikipedia search failed (HTTP ${res.status}).` };

    let data;
    try {
        data = res.json();
    } catch {
        return { error: "Wikipedia search returned an invalid response." };
    }

    const hitTitle = Array.isArray(data?.[1]) ? cleanText(data[1][0]) : "";
    const hitDescription = Array.isArray(data?.[2]) ? cleanText(data[2][0]) : "";
    const hitUrl = Array.isArray(data?.[3]) ? safeHttpUrl(data[3][0]) : null;

    if (!hitTitle) {
        return { notFound: true };
    }

    return { hitTitle, hitDescription, hitUrl };
}

async function lookupWikipedia(lang, query) {
    const direct = await fetchSummaryByTitle(lang, query);
    if (!alive || direct.aborted) return { aborted: true };

    if (direct.data) {
        return { article: normalizeArticle(direct.data, lang, query, null) };
    }

    if (direct.error) {
        return { error: direct.error };
    }

    // 404 on direct page summary -> fall back to OpenSearch top hit
    const search = await fetchOpenSearchTopHit(lang, query);
    if (!alive || search.aborted) return { aborted: true };
    if (search.error) return { error: search.error };
    if (search.notFound || !search.hitTitle) return { notFound: true };

    const fallbackSummary = await fetchSummaryByTitle(lang, search.hitTitle);
    if (!alive || fallbackSummary.aborted) return { aborted: true };

    if (fallbackSummary.data) {
        return {
            article: normalizeArticle(
                fallbackSummary.data,
                lang,
                search.hitTitle,
                search.hitUrl
            ),
        };
    }

    if (search.hitUrl) {
        return {
            article: normalizeArticle(
                {
                    title: search.hitTitle,
                    extract: search.hitDescription,
                },
                lang,
                search.hitTitle,
                search.hitUrl
            ),
        };
    }

    return fallbackSummary.error ? { error: fallbackSummary.error } : { notFound: true };
}

// --- Slash command registration ---

if (typeof phoenix.commands?.register === "function") {
    const remove = phoenix.commands.register({
        name: "wiki",
        description: "Search Wikipedia for an article summary (usage: /wiki <query>)",
        options: [
            { name: "query", description: "Wikipedia search query or article title", type: "text", required: true },
        ],
        async execute(args, ctx) {
            const rawQuery = ctx?.options?.query ?? args;
            const query = typeof rawQuery === "string" ? rawQuery.trim() : "";
            if (!query) {
                replyLocal(ctx, "Usage: /wiki <query>");
                return;
            }

            if (typeof phoenix.fetch !== "function") {
                replyLocal(ctx, "Wikisearch requires the http permission (phoenix.fetch is unavailable).");
                return;
            }

            const lang = effectiveLanguage();
            let lookup;
            try {
                lookup = await lookupWikipedia(lang, query);
            } catch (err) {
                if (!alive) return;
                phoenix.log?.error?.("Wikisearch fetch error:", err);
                replyLocal(ctx, `Failed to search Wikipedia (${lang}) for "${query}".`);
                return;
            }

            if (!alive || lookup.aborted) return;

            if (lookup.error) {
                replyLocal(ctx, lookup.error);
                return;
            }

            if (lookup.notFound || !lookup.article) {
                replyLocal(ctx, `No Wikipedia article found for "${query}" (${lang}).`);
                return;
            }

            const mode = effectiveOutputMode();
            if (mode === "send") {
                return formatChatMessage(lookup.article);
            }
            if (mode === "sheet") {
                return await showResultSheet(ctx, lookup.article);
            }
            showLocalResult(ctx, lookup.article);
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
