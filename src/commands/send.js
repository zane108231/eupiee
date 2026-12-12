const {
    SlashCommandBuilder,
    MessageFlags,
    EmbedBuilder,
} = require("discord.js");
const coordinator = require("../utils/mongoCoordinator");
const { isDeveloper } = require("../utils/developerAccess");
const { getGuildData } = require("../utils/mongoGuildData");

function findSessionByChannelId(channelId) {
    const input = String(channelId || "").trim();
    if (!input) return null;

    const directOwner = coordinator.getSessionOwner(input);
    if (directOwner) {
        return { voiceChannelId: input, botId: directOwner };
    }

    // Also accept the session's assigned text channel ID.
    for (const [voiceChannelId, textChannelId] of coordinator.sessionChannels.entries()) {
        if (String(textChannelId) === input) {
            const botId = coordinator.getSessionOwner(voiceChannelId);
            if (botId) return { voiceChannelId, botId };
        }
    }
    return null;
}

module.exports = {
    primaryOnly: true,
    slashOnly: true,
    data: new SlashCommandBuilder()
        .setName("send")
        .setDescription("Send an embed message to a specific session channel (developer only)")
        .addStringOption((option) =>
            option
                .setName("channelid")
                .setDescription("Voice channel ID (or session text channel ID) of the target session")
                .setRequired(true)
        )
        .addStringOption((option) =>
            option
                .setName("message")
                .setDescription("Message to send as an embed")
                .setRequired(true)
        ),

    async execute(interaction) {
        if (!isDeveloper(interaction.user?.id)) {
            return interaction.reply({
                content: "Only a configured Euphie developer can use this command.",
                flags: MessageFlags.Ephemeral,
            });
        }

        const channelId = interaction.options.getString("channelid", true);
        const messageText = interaction.options.getString("message", true);

        const session = findSessionByChannelId(channelId);
        if (!session) {
            return interaction.reply({
                content: "No active Euphie session found for that channel ID.",
                flags: MessageFlags.Ephemeral,
            });
        }

        const ownerClient = coordinator.getClient(session.botId);
        const guildId = coordinator.sessionGuilds.get(session.voiceChannelId);
        const player =
            ownerClient && guildId
                ? ownerClient.riffy?.players?.get(guildId) || null
                : null;

        let textChannelId =
            player?.assignedTextChannel ||
            player?.textChannel ||
            coordinator.getSessionChannel(session.voiceChannelId) ||
            null;
        if (!textChannelId && guildId) {
            textChannelId = getGuildData(guildId).playerChannelId || null;
        }
        if (!textChannelId) {
            return interaction.reply({
                content: "That session exists but has no assigned text channel.",
                flags: MessageFlags.Ephemeral,
            });
        }

        const targetChannel =
            ownerClient?.channels?.cache?.get(textChannelId) ||
            (await ownerClient?.channels
                ?.fetch(textChannelId)
                .catch(() => null));
        if (!targetChannel) {
            return interaction.reply({
                content: "Could not find the session's text channel.",
                flags: MessageFlags.Ephemeral,
            });
        }

        const embed = new EmbedBuilder()
            .setColor(0x2b2d31)
            .setDescription(messageText);

        try {
            await targetChannel.send({
                embeds: [embed],
                allowedMentions: { parse: [] },
            });
        } catch (error) {
            console.error(
                `[euphire] /send failed for session ${session.voiceChannelId}:`,
                error.message
            );
            return interaction.reply({
                content: "Failed to send the message to that session channel.",
                flags: MessageFlags.Ephemeral,
            });
        }

        return interaction.reply({
            content: `Sent to the session channel in <#${textChannelId}>.`,
            flags: MessageFlags.Ephemeral,
        });
    },
};
