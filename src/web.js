const path = require("path");
const express = require("express");
const helmet = require("helmet");
const { rateLimit } = require("express-rate-limit");
const { MessageType, SnowflakeUtil } = require("discord.js");
const { isForum, isViewable } = require("./channels");
const { renderMarkdown, toPlainText, formatDate } = require("./markdown");
const store = require("./store");

const MESSAGES_PER_PAGE = 5;
const COMMENTS_PER_PAGE = 20;
const TOPICS_PER_PAGE = 25;
const LOADING_TIMEOUT = 8000;
const SITEMAP_LIMIT = 50000;

// An error with a message that is safe to show to visitors
class PageError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

// Large channels take a while to fetch, so show a loading page instead of hanging
function orLoading(promise) {
    let timer;
    const timeout = new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new PageError(503, "CordML is still loading this page, it will refresh in a few seconds.")), LOADING_TIMEOUT);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function paginate(items, page, perPage) {
    const total = Math.max(1, Math.ceil(items.length / perPage));
    const current = Math.min(Math.max(1, parseInt(page) || 1), total);
    return { items: items.slice((current - 1) * perPage, current * perPage), pagination: { current, total, offset: (current - 1) * perPage } };
}

const queryString = value => typeof value === "string" ? value.trim().slice(0, 100) : "";

// Forwarded messages keep their content in a snapshot
const getContent = msg => msg.content || msg.messageSnapshots?.first()?.content || "";

// The first line of a message is its title, unless it's a code block or just a long paragraph
function splitTitle(msg, context) {
    const content = getContent(msg).trim();
    const [first, ...rest] = content.split("\n");
    if(!first) return { title: `Message from ${msg.author.displayName}`, body: "" };
    const title = toPlainText(first.startsWith("```") ? content : first, context, 100);
    if(!title || first.startsWith("```") || title.endsWith("...")) return { title: title || `Message from ${msg.author.displayName}`, body: content };
    return { title, body: rest.join("\n") };
}

const lastActivity = thread => thread.lastMessageId ? SnowflakeUtil.timestampFrom(thread.lastMessageId) : thread.createdTimestamp;

// The thread attached to a message, or the one a "started a thread" message is about
function findThread(threads, msg) {
    return threads.get(msg.type === MessageType.ThreadCreated ? msg.reference?.channelId : msg.id);
}

const isHTTP = url => /^https?:\/\//i.test(url ?? "");
const toJSONLD = data => JSON.stringify(data).replace(/</g, "\\u003c");
const escapeXML = text => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function createApp(client, db) {
    const baseURL = process.env.BASE_URL.replace(/\/+$/, "");
    const app = express();
    app.set("view engine", "ejs");
    app.set("views", path.join(__dirname, "../views"));
    // Trust X-Forwarded-For from a reverse proxy on this machine or network, needed for rate limiting
    app.set("trust proxy", "loopback, uniquelocal");
    Object.assign(app.locals, { baseURL, renderMarkdown, toPlainText, formatDate, toJSONLD, isHTTP, getContent, findThread, lastActivity, MessageType });

    app.use(helmet({
        contentSecurityPolicy: {
            useDefaults: false,
            directives: {
                defaultSrc: ["'none'"],
                styleSrc: ["'self'"],
                imgSrc: ["'self'", "https://cdn.discordapp.com", "https://*.discordapp.net"],
                mediaSrc: ["https://cdn.discordapp.com", "https://*.discordapp.net"],
                formAction: ["'self'"],
                baseUri: ["'none'"],
                frameAncestors: ["'none'"]
            }
        }
    }));
    app.use(express.static(path.join(__dirname, "../public")));
    app.use(rateLimit({ windowMs: 60 * 1000, limit: 300, standardHeaders: true, legacyHeaders: false }));

    // Looks up a registered channel, checking every time that it may still be shown
    async function getPage(id) {
        const pages = await db.getPages();
        const channel = pages.has(id) ? client.channels.cache.get(id) : null;
        if(!channel || !isViewable(channel)) throw new PageError(404, "This page doesn't exist, or is no longer available.");
        return { channel, pages, contextFor: msg => ({ guild: channel.guild, mentions: msg?.mentions, pages }) };
    }

    app.get("/", async (req, res) => {
        const pages = await db.getPages();
        const guilds = new Map();
        for(const id of pages) {
            const channel = client.channels.cache.get(id);
            if(!channel || !isViewable(channel)) continue;
            if(!guilds.has(channel.guild)) guilds.set(channel.guild, []);
            guilds.get(channel.guild).push(channel);
        }
        res.render("index", { guilds, isForum, clientId: process.env.CLIENTID });
    });

    app.get("/robots.txt", (req, res) => {
        res.type("text/plain").send(`User-agent: *\nDisallow: /*?q=\nSitemap: ${baseURL}/sitemap.xml\n`);
    });

    app.get("/sitemap.xml", async (req, res) => {
        const urls = [{ loc: baseURL }];
        for(const id of await db.getPages()) {
            const channel = client.channels.cache.get(id);
            if(!channel || !isViewable(channel)) continue;
            urls.push({ loc: `${baseURL}/${id}` });
            // Only includes posts of channels that have been visited recently, crawlers find the rest through links
            for(const thread of store.peek("threads", channel)) {
                urls.push({ loc: `${baseURL}/${id}/${thread.id}`, lastmod: lastActivity(thread) });
            }
        }
        const entries = urls.slice(0, SITEMAP_LIMIT).map(({ loc, lastmod }) =>
            `  <url><loc>${escapeXML(loc)}</loc>${lastmod ? `<lastmod>${new Date(lastmod).toISOString()}</lastmod>` : ""}</url>\n`);
        res.type("application/xml").send('<?xml version="1.0" encoding="UTF-8"?>\n'
            + `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries.join("")}</urlset>`);
    });

    async function renderForum(req, res, { channel, contextFor }) {
        const threads = await orLoading(store.getThreads(channel));
        const query = queryString(req.query.q);
        const tag = channel.availableTags.find(tag => tag.id === req.query.tag);

        const topics = [...threads.values()]
            .filter(thread => !tag || thread.appliedTags.includes(tag.id))
            .filter(thread => thread.name.toLowerCase().includes(query.toLowerCase()))
            .sort((a, b) => isPinned(b) - isPinned(a) || lastActivity(b) - lastActivity(a));
        const { items, pagination } = paginate(topics, req.query.page, TOPICS_PER_PAGE);

        const authors = new Map(await orLoading(Promise.all(items.map(async thread =>
            [thread.id, await client.users.fetch(thread.ownerId).catch(() => null)]))));
        res.render("forum", { channel, topics: items, authors, isPinned, tag, query, pagination, context: contextFor() });
    }
    const isPinned = thread => Boolean(thread.flags?.has("Pinned"));

    app.get("/:channel", async (req, res) => {
        const page = await getPage(req.params.channel);
        const { channel, contextFor } = page;
        if(isForum(channel)) return renderForum(req, res, page);

        const [messages, threads] = await orLoading(Promise.all([store.getMessages(channel), store.getThreads(channel)]));
        const query = queryString(req.query.q);
        const found = messages.filter(msg => getContent(msg).toLowerCase().includes(query.toLowerCase())).reverse();
        const { items, pagination } = paginate(found, req.query.page, MESSAGES_PER_PAGE);
        res.render("channel", {
            channel, msgs: items, threads, query, pagination, contextFor,
            replies: new Map(messages.map(msg => [msg.id, msg])),
            truncated: messages.length >= store.MAX_MESSAGES
        });
    });

    // Either a message (with its thread as comments), or a thread / forum post
    app.get("/:channel/:id", async (req, res) => {
        const { channel, contextFor } = await getPage(req.params.channel);
        const { id } = req.params;
        const [messages, threads] = await orLoading(Promise.all([isForum(channel) ? [] : store.getMessages(channel), store.getThreads(channel)]));
        const msg = messages.find(msg => msg.id === id && msg.type !== MessageType.ThreadCreated);
        const thread = threads.get(id);
        if(!msg && !thread) throw new PageError(404, "This message doesn't exist, or was deleted.");

        const posts = thread ? await orLoading(store.getMessages(thread)) : [];
        const { items, pagination } = paginate(posts, req.query.page, COMMENTS_PER_PAGE);
        const first = msg ?? posts[0];
        res.render(msg ? "page" : "thread", {
            channel, msg, thread, first, posts: items, count: posts.length, pagination, contextFor,
            replies: new Map([...messages, ...posts].map(msg => [msg.id, msg])),
            ...(msg ? splitTitle(msg, contextFor(msg)) : { title: thread.name }),
            tags: thread && isForum(channel) ? channel.availableTags.filter(tag => thread.appliedTags.includes(tag.id)) : []
        });
    });

    app.use((req, res, next) => next(new PageError(404, "This page doesn't exist.")));

    // Express needs all four parameters to see this as an error handler
    app.use((e, req, res, next) => {
        if(res.headersSent) return next(e);
        const status = e instanceof PageError ? e.status : e.status === 400 ? 400 : 500;
        if(status === 500) console.error(e);
        if(status === 503) res.set("Retry-After", "10");
        const message = e instanceof PageError ? e.message : "Something went wrong, please try again later.";
        res.status(status).render("error", { status, message });
    });

    return app;
}

module.exports = { createApp, paginate, splitTitle };
