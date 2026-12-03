const {
    ChannelType,
    SlashCommandBuilder,
} = require("discord.js");
const { getGuildData, saveGuildData } = require("../utils/mongoGuildData");
const coordinator = require("../utils/mongoCoordinator");
const { isServerAdmin } = require("../utils/permissions");

function getPlayer(interaction, client) {
    const voiceChannelId = interaction.member?.voice?.channel?.id;
    if (!voiceChannelId) return null;
    const player = client.riffy?.players?.get(interaction.guild?.id);
    return player?.voiceChannel === voiceChannelId ? player : null;
}

function getChannelId(interaction) {
    const mentioned = interaction.message?.mentions?.channels?.first?.();
    if (mentioned) return mentioned.id;
    const arg = (interaction.args || []).find((token) =>
        /^<#\d{17,20}>$/.test(token) || /^\d{17,20}$/.test(token)
    );
    return arg?.replace(/[<#>]/g, "") || null;
}

function isSessionOwner(interaction, player) {
    return String(coordinator.getSessionDJ(player.voiceChannel) || "") ===
        String(interaction.user.id);
}

module.exports = {
    commands: [
        {
            aliases: [],
            data: new SlashCommandBuilder()
                .setName("rebind")
                .setDescription("Update the session announcement channel")
                .addChannelOption((option) =>
                    option
                        .setName("channel")
                        .setDescription("Text channel for announcements")
                        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
                        .setRequired(false)
                ),
            async execute(interaction, client) {
                const player = getPlayer(interaction, client);
                if (!player) {
                    return interaction.reply({
                        content: "Join the active music session's voice channel first.",
                    });
                }
                if (!isSessionOwner(interaction, player)) {
                    return interaction.reply({
                        content: "Only the current session owner can rebind announcements.",
                    });
                }

                const channelId =
                    interaction.options?.getChannel?.("channel")?.id ||
                    getChannelId(interaction);
                if (!channelId) {
                    return interaction.reply({
                        content: "Usage: `e!rebind <text channel>`",
                    });
                }
                const channel =
                    interaction.guild.channels.cache.get(channelId) ||
                    (await interaction.guild.channels.fetch(channelId));
                if (
                    !channel ||
                    channel.guildId !== interaction.guild.id ||
                    !channel.isTextBased() ||
                    typeof channel.send !== "function"
                ) {
                    return interaction.reply({
                        content: "Choose a text channel in this server.",
                    });
                }

                const guildData = getGuildData(interaction.guild.id);
                player.assignedTextChannel = channel.id;
                player.textChannel = channel.id;
                guildData.playerChannelId = channel.id;
                guildData.playerMessageId = null;
                coordinator.setSessionChannel(player.voiceChannel, channel.id);
                await saveGuildData(interaction.guild.id, guildData);
                return interaction.reply({
                    content: `Session announcements are now bound to ${channel}.`,
                });
            },
        },
        {
            aliases: ["claim ownership", "claimownership", "co"],
            data: new SlashCommandBuilder()
                .setName("claim-ownership")
                .setDescription("Claim ownership of the current session"),
            async execute(interaction, client) {
                const player = getPlayer(interaction, client);
                if (!player) {
                    return interaction.reply({
                        content: "Join the active music session's voice channel first.",
                    });
                }
                const ownerId = coordinator.getSessionDJ(player.voiceChannel);
                const ownerPresent =
                    ownerId &&
                    interaction.member?.voice?.channel?.members?.has(ownerId);
                if (
                    ownerId &&
                    ownerId !== interaction.user.id &&
                    ownerPresent &&
                    !isServerAdmin(interaction.member)
                ) {
                    return interaction.reply({
                        content: "The current session owner is still in the voice channel.",
                    });
                }

                await coordinator.transferSessionDJ(
                    player.voiceChannel,
                    interaction.user.id
                );
                const guildData = getGuildData(interaction.guild.id);
                guildData.djOwnerId = interaction.user.id;
                await saveGuildData(interaction.guild.id, guildData);
                return interaction.reply({
                    content: "You are now the owner of this music session.",
                });
            },
        },
    ],
};
