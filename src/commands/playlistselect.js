const {
    SlashCommandBuilder,
    MessageFlags,
} = require("discord.js");
const {
    buildPlaylistTrackSelectionPayload,
    createPlaylistSelection,
} = require("../utils/playlistSelection");
const { replyNotInVoiceChannel } = require("../utils/permissions");
const {
    addPlaybackSlashOptions,
    readPlaybackArguments,
} = require("../utils/playbackOptions");

const PLAYBACK_OPTIONS = [
    "sort",
    "start",
    "end",
    "page",
    "shuffle",
    "reverse",
    "insert",
    "now",
    "remove",
];

module.exports = {
    aliases: ["playselect", "select play", "selectplay"],
    data: addPlaybackSlashOptions(
        new SlashCommandBuilder()
            .setName("playlistselect")
            .setDescription("Select and queue one track from a playlist URL")
            .addStringOption((option) =>
                option
                    .setName("url")
                    .setDescription("Playlist URL")
                    .setRequired(true)
            ),
        PLAYBACK_OPTIONS
    ),

    async execute(interaction, client) {
        const parsed = readPlaybackArguments(
            interaction,
            PLAYBACK_OPTIONS,
            "url"
        );
        const query = parsed.query;
        if (parsed.error) {
            return interaction.reply({
                content: parsed.error,
                flags: MessageFlags.Ephemeral,
            });
        }
        if (!query) {
            return interaction.reply({
                content: "Usage: `e!playselect <playlist URL>`",
                flags: MessageFlags.Ephemeral,
            });
        }
        if (!interaction.member?.voice?.channel) {
            return replyNotInVoiceChannel(interaction);
        }

        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const selection = await createPlaylistSelection(
            client,
            interaction,
            query,
            parsed.options
        );
        if (selection.error) {
            return interaction.editReply({ content: selection.error });
        }
        if (!selection.tracks.length) {
            return interaction.editReply({
                content: "No playable tracks were found in that playlist.",
            });
        }

        return interaction.editReply(
            buildPlaylistTrackSelectionPayload(selection)
        );
    },
};
