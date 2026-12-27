// Registers the slash commands with Discord, run this after changing src/commands.js
require("dotenv").config({ quiet: true });
const { REST, Routes } = require("discord.js");
const { commands } = require("./src/commands");

const rest = new REST().setToken(process.env.TOKEN);

rest.put(Routes.applicationCommands(process.env.CLIENTID), { body: commands })
    .then(() => console.log("Successfully registered application commands."))
    .catch(e => {
        console.error(e);
        process.exitCode = 1;
    });
