const { ChannelType, MessageType } = require("discord.js");

// In-memory cache of messages and thread lists. Gateway events keep it current, and it is also
// refetched in the background every so often to pick up anything that was missed.
const REFRESH_AFTER = 15 * 60 * 1000;
// Discord's attachment links expire after about a day, so never show anything older than this
const EXPIRE_AFTER = 12 * 60 * 60 * 1000;
const MAX_ENTRIES = 500;
const MAX_MESSAGES = 10000;
const MAX_THREADS = 5000;

const VISIBLE_TYPES = [MessageType.Default, MessageType.Reply, MessageType.ChatInputCommand, MessageType.ContextMenuCommand, MessageType.ThreadCreated];
const PUBLIC_THREADS = [ChannelType.PublicThread, ChannelType.AnnouncementThread];

const cache = new Map();

function load(key, entry, fetchAll) {
    entry.changes = [];
    entry.loading = fetchAll().then(items => {
        // Replay whatever happened while we were fetching
        for(const change of entry.changes) change(items);
        entry.items = items;
        entry.loadedAt = Date.now();
    }).finally(() => {
        entry.loading = null;
        entry.changes = [];
        if(!entry.items && cache.get(key) === entry) cache.delete(key);
    });
    return entry.loading;
}

async function getCached(key, fetchAll) {
    let entry = cache.get(key);
    if(entry?.items && Date.now() - entry.loadedAt > EXPIRE_AFTER) entry = null;
    if(!entry) entry = { items: null, loadedAt: 0, loading: null, changes: [] };

    // Reinsert so that the least recently viewed entry is always first
    cache.delete(key);
    cache.set(key, entry);
    if(cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value);

    if(!entry.items) {
        await (entry.loading ?? load(key, entry, fetchAll));
    } else if(!entry.loading && Date.now() - entry.loadedAt > REFRESH_AFTER) {
        load(key, entry, fetchAll).catch(e => console.error(`Failed to refresh ${key}:`, e.message));
    }
    return entry.items;
}

function update(key, change) {
    const entry = cache.get(key);
    if(!entry) return;
    if(entry.items) change(entry.items);
    if(entry.loading) entry.changes.push(change);
}

async function fetchMessages(channel) {
    const messages = new Map();
    let before;
    while(messages.size < MAX_MESSAGES) {
        const batch = await channel.messages.fetch({ limit: 100, before, cache: false });
        for(const [id, msg] of batch) messages.set(id, msg);
        if(batch.size < 100) break;
        before = batch.lastKey();
    }
    console.log(`Fetched ${messages.size} messages from ${channel.id}.`);
    return messages;
}

async function fetchThreads(channel) {
    const threads = new Map();
    const add = batch => {
        for(const [id, thread] of batch) {
            // Private threads are never shown on the web
            if(thread.parentId === channel.id && PUBLIC_THREADS.includes(thread.type)) threads.set(id, thread);
        }
    };

    add((await channel.threads.fetchActive()).threads);
    let before;
    while(threads.size < MAX_THREADS) {
        const batch = await channel.threads.fetchArchived({ type: "public", limit: 100, before });
        add(batch.threads);
        if(!batch.hasMore || !batch.threads.size) break;
        before = batch.threads.last();
    }
    console.log(`Fetched ${threads.size} threads from ${channel.id}.`);
    return threads;
}

const byId = (a, b) => a.id.length - b.id.length || (a.id < b.id ? -1 : 1);

// Returns the visible messages of a channel or thread, oldest first
async function getMessages(channel) {
    const messages = await getCached(`messages:${channel.id}`, () => fetchMessages(channel));
    return [...messages.values()].filter(msg => VISIBLE_TYPES.includes(msg.type)).sort(byId);
}

// Returns a Map of the public threads (or forum posts) in a channel
const getThreads = channel => getCached(`threads:${channel.id}`, () => fetchThreads(channel));

// Returns the messages or threads of a channel that are already loaded, without asking Discord
const peek = (kind, channel) => [...(cache.get(`${kind}:${channel.id}`)?.items?.values() ?? [])];

function setMessage(msg) {
    if(!msg.partial) update(`messages:${msg.channelId}`, messages => messages.set(msg.id, msg));
}

function deleteMessage(channelId, id) {
    update(`messages:${channelId}`, messages => messages.delete(id));
}

function setThread(thread) {
    if(PUBLIC_THREADS.includes(thread.type)) update(`threads:${thread.parentId}`, threads => threads.set(thread.id, thread));
}

function deleteThread(thread) {
    update(`threads:${thread.parentId}`, threads => threads.delete(thread.id));
    cache.delete(`messages:${thread.id}`);
}

function deleteChannel(id) {
    for(const thread of peek("threads", { id })) cache.delete(`messages:${thread.id}`);
    cache.delete(`threads:${id}`);
    cache.delete(`messages:${id}`);
}

module.exports = { MAX_MESSAGES, getMessages, getThreads, peek, setMessage, deleteMessage, setThread, deleteThread, deleteChannel };
