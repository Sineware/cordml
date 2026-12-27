const { Client, Events, GatewayIntentBits, Partials } = require("discord.js");
const { handleCommand } = require("./commands");
const store = require("./store");

const options = {
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent
    ],
    // Needed to hear about edits and deletes of messages sent before the bot started
    partials: [Partials.Message]
};

function createBot(db) {
    const client = new Client(options);

    client.on(Events.Error, e => console.error("Discord client error:", e));
    client.on(Events.InteractionCreate, interaction => handleCommand(interaction, db));
    registerEvents(client, db);
    return client;
}

// Keeps the database and cached pages in sync with Discord
function registerEvents(client, db) {
    client.on(Events.MessageCreate, msg => store.setMessage(msg));
    client.on(Events.MessageUpdate, (old, msg) => store.setMessage(msg));
    client.on(Events.MessageDelete, msg => store.deleteMessage(msg.channelId, msg.id));
    client.on(Events.MessageBulkDelete, (msgs, channel) => {
        for(const id of msgs.keys()) store.deleteMessage(channel.id, id);
    });

    client.on(Events.ThreadCreate, thread => store.setThread(thread));
    client.on(Events.ThreadUpdate, (old, thread) => store.setThread(thread));
    client.on(Events.ThreadDelete, thread => store.deleteThread(thread));

    // Remove pages from the database if the channel is deleted, or the bot leaves the server
    client.on(Events.ChannelDelete, async channel => {
        try {
            store.deleteChannel(channel.id);
            await db.removePage(channel.id);
        } catch(e) {
            console.error(e);
        }
    });
    client.on(Events.GuildDelete, async guild => {
        try {
            await db.removeGuild(guild.id);
        } catch(e) {
            console.error(e);
        }
    });
}

module.exports = { options, createBot, registerEvents };
