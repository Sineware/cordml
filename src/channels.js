const { ChannelType, PermissionFlagsBits } = require("discord.js");

const FORUM_TYPES = [ChannelType.GuildForum, ChannelType.GuildMedia];
const PAGE_TYPES = [ChannelType.GuildText, ChannelType.GuildAnnouncement, ...FORUM_TYPES];

const isForum = channel => FORUM_TYPES.includes(channel.type);

function canRead(channel) {
    const permissions = channel.permissionsFor(channel.guild.members.me);
    return Boolean(permissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory]));
}

// Whether everybody in the server can see this channel
function isPublic(channel) {
    return Boolean(channel.permissionsFor(channel.guild.roles.everyone)?.has(PermissionFlagsBits.ViewChannel));
}

// Whether a channel is allowed to be shown on the web at all
const isViewable = channel => PAGE_TYPES.includes(channel.type) && !channel.nsfw && canRead(channel);

module.exports = { PAGE_TYPES, isForum, canRead, isPublic, isViewable };
