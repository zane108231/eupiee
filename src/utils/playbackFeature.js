const { SlashCommandBuilder, MessageFlags } = require("discord.js");
const playCommand = require("../commands/play");
const {
    addPlaybackSlashOptions,
    readPlaybackArguments,
} = require("./playbackOptions");

function createPlaybackFeature({
    name,
    description,
    transformQuery,
    afterPlay,
    options = [],
}) {
    return {
        data: addPlaybackSlashOptions(
            new SlashCommandBuilder()
                .setName(name)
                .setDescription(description)
                .addStringOption((option) =>
                    option
                        .setName("query")
                        .setDescription("Search term or supported URL")
                        .setRequired(true)
                ),
            options
        ),

        async execute(interaction, client) {
            const parsed = readPlaybackArguments(interaction, options);
            const rawQuery = parsed.query;
            if (parsed.error) {
                return interaction.reply({
                    content: parsed.error,
                    flags: MessageFlags.Ephemeral,
                });
            }
            if (!rawQuery) {
                return interaction.reply({
                    content: `Usage: \`e!${name} <search term or URL>\``,
                    flags: MessageFlags.Ephemeral,
                });
            }

            interaction.queryOverride = transformQuery
                ? transformQuery(rawQuery)
                : rawQuery;
            interaction.playbackOptions = {
                ...parsed.options,
                ...(name === "playleave" ? { leaveAfterQueueEnd: true } : {}),
            };
            interaction.playbackQueryQueued = false;
            interaction.onPlaybackQueued = afterPlay;
            try {
                const result = await playCommand.execute(interaction, client);
                return result;
            } finally {
                delete interaction.queryOverride;
                delete interaction.playbackOptions;
                delete interaction.playbackQueryQueued;
                delete interaction.onPlaybackQueued;
            }
        },
    };
}

module.exports = { createPlaybackFeature };
