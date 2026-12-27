require("dotenv").config({ quiet: true });
const { Events } = require("discord.js");
const db = require("./db");
const { createBot } = require("./bot");
const { createApp } = require("./web");

const PORT = process.env.PORT || 3000;

// Node ignores these by default when it's the main process in a container
for(const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(0));

(async () => {
    console.log("Starting CordML Server...");
    for(const name of ["TOKEN", "CLIENTID", "BASE_URL"]) {
        if(!process.env[name]) throw new Error(`Missing ${name} in the environment (see .env.example)`);
    }

    console.log("Connecting to Postgres...");
    await db.init();

    const client = createBot(db);
    // The webserver reads channels from the bot, so only start it once the bot is ready
    client.once(Events.ClientReady, () => {
        console.log(`Logged in as ${client.user.tag}!`);
        createApp(client, db).listen(PORT, e => {
            if(e) throw e;
            console.log(`Listening on port ${PORT}`);
        });
    });
    await client.login(process.env.TOKEN);
})().catch(e => {
    console.error(e);
    process.exit(1);
});
