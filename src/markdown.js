const { Marked } = require("marked");
const { FilterXSS, escapeAttrValue, escapeHtml } = require("xss");
const { isPublic } = require("./channels");

// Discord flavoured Markdown. Each parse gets a context of { guild, mentions, pages } to resolve mentions with.
const marked = new Marked({ breaks: true, gfm: true });

const TIMESTAMP_FORMATS = {
    t: { timeStyle: "short" },
    T: { timeStyle: "medium" },
    d: { dateStyle: "short" },
    D: { dateStyle: "long" },
    F: { dateStyle: "full", timeStyle: "short" }
};

function formatDate(date, format = { dateStyle: "medium", timeStyle: "short" }) {
    return new Date(date).toLocaleString("en-US", { ...format, timeZone: "UTC" }) + (format.timeStyle ? " UTC" : "");
}

const mention = text => `<span class="mention">${escapeHtml(text)}</span>`;

function renderChannelMention(id, { guild, pages }) {
    const channel = guild?.channels.cache.get(id);
    if(channel && pages?.has(id)) return `<a class="mention" href="/${id}">#${escapeHtml(channel.name)}</a>`;
    // Don't leak the names of private channels
    return mention(channel && !channel.isThread() && isPublic(channel) ? `#${channel.name}` : "#unknown");
}

const inline = (name, start, rule, renderer, children = false) => ({
    name,
    level: "inline",
    start: src => {
        const index = src.indexOf(start);
        return index < 0 ? undefined : index;
    },
    tokenizer(src) {
        const match = rule.exec(src);
        if(!match) return;
        const token = { type: name, raw: match[0], match };
        if(children) token.tokens = this.lexer.inlineTokens(match[1]);
        return token;
    },
    renderer(token) {
        return renderer.call(this, token, this.parser.options.context);
    }
});

marked.use({
    extensions: [
        inline("spoiler", "||", /^\|\|([\s\S]+?)\|\|/, function(token) {
            return `<span class="spoiler" tabindex="0" title="Spoiler">${this.parser.parseInline(token.tokens)}</span>`;
        }, true),
        inline("underline", "__", /^__([\s\S]+?)__(?!_)/, function(token) {
            return `<u>${this.parser.parseInline(token.tokens)}</u>`;
        }, true),
        inline("emoji", "<", /^<(a?):(\w{2,32}):(\d{17,20})>/, ({ match }) => {
            const [, animated, name, id] = match;
            return `<img class="emoji" src="https://cdn.discordapp.com/emojis/${id}.${animated ? "gif" : "webp"}" alt=":${name}:" title=":${name}:" loading="lazy">`;
        }),
        inline("userMention", "<@", /^<@!?(\d{17,20})>/, ({ match }, { mentions }) => {
            return mention(`@${mentions?.users.get(match[1])?.displayName ?? "unknown-user"}`);
        }),
        inline("roleMention", "<@&", /^<@&(\d{17,20})>/, ({ match }, { guild }) => {
            return mention(`@${guild?.roles.cache.get(match[1])?.name ?? "unknown-role"}`);
        }),
        inline("channelMention", "<#", /^<#(\d{17,20})>/, ({ match }, context) => renderChannelMention(match[1], context)),
        inline("commandMention", "</", /^<\/([\w\- ]+):\d{17,20}>/, ({ match }) => mention(`/${match[1]}`)),
        inline("timestamp", "<t:", /^<t:(-?\d{1,13})(?::([tTdDfFsSR]))?>/, ({ match }) => {
            const date = new Date(Number(match[1]) * 1000);
            if(isNaN(date)) return escapeHtml(match[0]);
            return `<time datetime="${date.toISOString()}">${formatDate(date, TIMESTAMP_FORMATS[match[2]])}</time>`;
        }),
        {
            name: "subtext",
            level: "block",
            start: src => src.match(/^-# /m)?.index,
            tokenizer(src) {
                const match = /^-# ([^\n]+)(?:\n|$)/.exec(src);
                if(match) return { type: "subtext", raw: match[0], tokens: this.lexer.inlineTokens(match[1]) };
            },
            renderer(token) {
                return `<p class="subtext">${this.parser.parseInline(token.tokens)}</p>\n`;
            }
        }
    ],
    tokenizer: {
        // Discord has no raw HTML or indented code blocks, so show them as the text they are
        html: () => undefined,
        tag: () => undefined,
        code: () => undefined,
        // Quotes only cover the lines that start with >, or everything after >>>
        blockquote(src) {
            const match = /^>>> ([\s\S]+)/.exec(src) ?? /^(?:> [^\n]*(?:\n|$))+/.exec(src);
            if(!match) return;
            const text = match[1] ?? match[0].replace(/^> /gm, "");
            return { type: "blockquote", raw: match[0], text, tokens: this.lexer.blockTokens(text, []) };
        }
    },
    renderer: {
        link({ href, tokens }) {
            const text = this.parser.parseInline(tokens);
            // Links to messages in channels that have a page can stay on this site
            const [, channelId, messageId] = /^https:\/\/(?:\w+\.)?discord\.com\/channels\/\d+\/(\d+)(?:\/(\d+))?$/.exec(href) ?? [];
            if(this.parser.options.context.pages?.has(channelId)) {
                return `<a href="/${channelId}${messageId ? `/${messageId}` : ""}">${text}</a>`;
            }
            return `<a href="${escapeHtml(href).replace(/"/g, "&quot;")}" rel="nofollow ugc noopener">${text}</a>`;
        },
        // Discord doesn't render these, and arbitrary image hosts could track our visitors
        image({ href, text }) {
            return `<a href="${escapeHtml(href).replace(/"/g, "&quot;")}" rel="nofollow ugc noopener">${escapeHtml(text || href)}</a>`;
        }
    }
});

// Everything that comes out of marked is filtered again, only allowing what we actually render
const filter = new FilterXSS({
    whiteList: {
        a: ["href", "class", "rel"],
        img: ["src", "alt", "title", "class", "loading"],
        span: ["class", "tabindex", "title"],
        time: ["datetime"],
        p: ["class"],
        code: ["class"],
        ol: ["start"],
        th: ["align"],
        td: ["align"],
        input: ["type", "checked", "disabled"],
        ...Object.fromEntries(["h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "br", "del", "em", "hr", "li", "pre",
            "strong", "table", "tbody", "thead", "tr", "u", "ul"].map(tag => [tag, []]))
    },
    safeAttrValue(tag, name, value) {
        if(name === "href" && !/^(https?:\/\/|mailto:|\/(?!\/))/i.test(value)) return "";
        if(name === "src" && !value.startsWith("https://cdn.discordapp.com/")) return "";
        return escapeAttrValue(value);
    }
});

const renderMarkdown = (text, context = {}) => filter.process(marked.parse(text ?? "", { context }));

// Turns Markdown into a single line of plain text, for titles and descriptions
function toPlainText(text, context, length = 150) {
    const plain = renderMarkdown((text ?? "").replace(/\|\|[\s\S]+?\|\|/g, "[spoiler]"), context)
        .replace(/<img [^>]*alt="([^"]*)"[^>]*>/g, "$1")
        .replace(/<\/?(?:a|code|del|em|span|strong|time|u)\b[^>]*>/g, "")
        .replace(/<[^>]+>/g, " ")
        .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;/g, "'").replace(/&amp;/g, "&")
        .replace(/\s+/g, " ").trim();
    const chars = [...plain];
    return chars.length > length ? chars.slice(0, length - 3).join("").trimEnd() + "..." : plain;
}

module.exports = { renderMarkdown, toPlainText, formatDate };
