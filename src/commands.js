const { InteractionContextType, MessageFlags, PermissionFlagsBits, SlashCommandBuilder } = require("discord.js");
const { PAGE_TYPES, canRead, isPublic } = require("./channels");
const store = require("./store");

const command = (name, description) => new SlashCommandBuilder()
    .setName(name)
    .setDescription(description)
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels);

const commands = [
    command("createpage", "Create a new webpage from a text channel or forum!")
        .addChannelOption(option => option.setName("channel").setDescription("The channel to create a webpage from")
            .addChannelTypes(...PAGE_TYPES).setRequired(true)),
    command("removepage", "Removes the webpage that represents a channel")
        .addChannelOption(option => option.setName("channel").setDescription("The channel that has a webpage")
            .addChannelTypes(...PAGE_TYPES).setRequired(true)),
    command("listpages", "Lists the webpages in this server")
].map(command => command.toJSON());

const pageURL = id => `${process.env.BASE_URL.replace(/\/+$/, "")}/${id}`;

// Default command permissions can be changed by server admins, so always check the channel itself too
const canManage = (interaction, channel) => channel.permissionsFor(interaction.user)?.has(PermissionFlagsBits.ManageChannels);

async function createPage(interaction, db) {
    const channel = interaction.guild.channels.cache.get(interaction.options.getChannel("channel").id);
    if(!channel) return "I can't see that channel! Give me the View Channel and Read Message History permissions first.";
    if(!canManage(interaction, channel)) return "You need the Manage Channels permission in that channel to do that.";
    if(channel.nsfw) return "Age-restricted channels can't be turned into webpages.";
    if(!canRead(channel)) return "I can't read that channel! Give me the View Channel and Read Message History permissions first.";

    const pages = await db.getPages();
    if(pages.has(channel.id)) return `That channel already has a webpage: ${pageURL(channel.id)}`;
    await db.addPage(channel.id, interaction.user.id, interaction.guildId);

    let reply = `You can now access that channel as a website at: ${pageURL(channel.id)}\nPublic threads in it are shown too.`;
    if(!isPublic(channel)) reply += "\n**Heads up:** this channel is private in Discord, but anybody can read the webpage. Use `/removepage` to undo this.";
    return reply;
}

async function removePage(interaction, db) {
    const channel = interaction.guild.channels.cache.get(interaction.options.getChannel("channel").id);
    if(!channel || !canManage(interaction, channel)) return "You need the Manage Channels permission in that channel to do that.";
    if(!await db.removePage(channel.id)) return "That channel doesn't have a webpage.";
    store.deleteChannel(channel.id);
    return "Removed the webpage for that channel!";
}

async function listPages(interaction, db) {
    const pages = await db.getPages();
    const channels = [...interaction.guild.channels.cache.filter(channel => pages.has(channel.id)).values()];
    if(!channels.length) return "This server has no webpages yet, create one with `/createpage`!";
    const lines = channels.slice(0, 20).map(channel => `<#${channel.id}>: ${pageURL(channel.id)}`);
    if(channels.length > 20) lines.push(`...and ${channels.length - 20} more`);
    return lines.join("\n");
}

const handlers = { createpage: createPage, removepage: removePage, listpages: listPages };

async function handleCommand(interaction, db) {
    if(!interaction.isChatInputCommand() || !interaction.inCachedGuild()) return;
    const handler = handlers[interaction.commandName];
    if(!handler) return;
    try {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        await interaction.editReply(await handler(interaction, db));
    } catch(e) {
        console.error(e);
        await interaction.editReply("Something went wrong, please try again later.").catch(() => {});
    }
}

module.exports = { commands, handleCommand };
