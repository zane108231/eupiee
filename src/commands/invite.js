const {
    SlashCommandBuilder,
    MessageFlags,
    PermissionFlagsBits,
} = require("discord.js");
const { isDeveloper } = require("../utils/developerAccess");

module.exports = {
    primaryOnly: true,
    slashOnly: true,
    data: new SlashCommandBuilder()
        .setName("invite")
        .setDescription("Create an invite link for a server this bot is in (developer only)")
        .addStringOption((option) =>
            option
                .setName("guildid")
                .setDescription("Server ID to create the invite for")
                .setRequired(true)
        )
        .addStringOption((option) =>
            option
                .setName("channelid")
                .setDescription("Text channel ID for the invite (defaults to system channel)")
                .setRequired(false)
        )
        .addIntegerOption((option) =>
            option
                .setName("maxuses")
                .setDescription("Max uses, 0 for unlimited")
                .setRequired(false)
        )
        .addIntegerOption((option) =>
            option
                .setName("maxage")
                .setDescription("Expiry in minutes, 0 for never")
                .setRequired(false)
        ),

    async execute(interaction) {
        if (!isDeveloper(interaction.user?.id)) {
            return interaction.reply({
                content: "Only a configured Euphie developer can use this command.",
                flags: MessageFlags.Ephemeral,
            });
        }

        const guildId = interaction.options.getString("guildid", true).trim();
        const channelId = interaction.options
            .getString("channelid", false)
            ?.trim();
        const maxUses = interaction.options.getInteger("maxuses", false) ?? 0;
        const maxAgeMinutes =
            interaction.options.getInteger("maxage", false) ?? 0;

        if (maxUses < 0 || maxUses > 100) {
            return interaction.reply({
                content: "`maxuses` must be between 0 and 100.",
                flags: MessageFlags.Ephemeral,
            });
        }
        if (maxAgeMinutes < 0 || maxAgeMinutes > 10080) {
            return interaction.reply({
                content: "`maxage` must be between 0 and 10080 minutes (7 days).",
                flags: MessageFlags.Ephemeral,
            });
        }

        const guild =
            interaction.client.guilds.cache.get(guildId) ||
            (await interaction.client.guilds.fetch(guildId).catch(() => null));
        if (!guild) {
            return interaction.reply({
                content: "This bot is not in that server.",
                flags: MessageFlags.Ephemeral,
            });
        }

        const canInvite = (channel) =>
            channel &&
            typeof channel.isTextBased === "function" &&
            channel.isTextBased() &&
            channel.permissionsFor(guild.members.me)?.has(
                PermissionFlagsBits.CreateInstantInvite
            );

        let channel = null;
        if (channelId) {
            channel =
                guild.channels.cache.get(channelId) ||
                (await guild.channels.fetch(channelId).catch(() => null));
            if (!canInvite(channel)) {
                return interaction.reply({
                    content: "That channel is not a text channel this bot can create invites in.",
                    flags: MessageFlags.Ephemeral,
                });
            }
        } else {
            channel = canInvite(guild.systemChannel) ? guild.systemChannel : null;
            if (!channel) {
                channel = guild.channels.cache.find(
                    (c) =>
                        c.isTextBased() &&
                        c.permissionsFor(guild.members.me)?.has(
                            PermissionFlagsBits.CreateInstantInvite
                        )
                );
            }
            if (!channel) {
                return interaction.reply({
                    content: "No text channel in that server allows this bot to create invites.",
                    flags: MessageFlags.Ephemeral,
                });
            }
        }

        try {
            const invite = await channel.createInvite({
                maxAge: maxAgeMinutes * 60,
                maxUses,
                unique: true,
                reason: "Developer /invite command",
            });
            return interaction.reply({
                content: `Invite for **${guild.name}** (${guild.id}):\n${invite.url}`,
                flags: MessageFlags.Ephemeral,
            });
        } catch (error) {
            console.error(
                `[euphire] /invite failed for guild ${guildId}:`,
                error.message
            );
            return interaction.reply({
                content: `Failed to create the invite: ${error.message}`,
                flags: MessageFlags.Ephemeral,
            });
        }
    },
};
