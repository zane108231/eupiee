const { SlashCommandBuilder, MessageFlags } = require("discord.js");
const { resolvePlaylistSelection } = require("../utils/playlistSelection");
const { replyNotInVoiceChannel } = require("../utils/permissions");
const playCommand = require("./play");
const {
    addPlaybackSlashOptions,
    parseFlagArguments,
    preparePlaybackTracks,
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
    aliases: ["single play", "singleplay", "ps"],
        data: addPlaybackSlashOptions(
            new SlashCommandBuilder()
                .setName("playingsingle")
                .setDescription("Queue a single track from a playlist URL")
                .addStringOption((option) =>
                    option
                        .setName("url")
                        .setDescription("Playlist URL")
                        .setRequired(true)
                )
                .addIntegerOption((option) =>
                    option
                        .setName("track")
                        .setDescription("Track number in the playlist (defaults to 1)")
                        .setMinValue(1)
                        .setRequired(false)
                ),
            PLAYBACK_OPTIONS
        ),

    async execute(interaction, client) {
            const parsed = Array.isArray(interaction.args)
                ? parseFlagArguments(interaction.args, PLAYBACK_OPTIONS)
                : readPlaybackArguments(
                      interaction,
                      PLAYBACK_OPTIONS,
                      "url"
                  );
            const query = Array.isArray(interaction.args)
                ? parsed.query[0]
                : parsed.query;
            const rawTrackNumber = Array.isArray(interaction.args)
                ? parsed.query[1]
                : null;
        const requestedIndex =
            rawTrackNumber == null
                    ? (Array.isArray(interaction.args)
                          ? 1
                          : interaction.options.getInteger("track") || 1)
                : Number(rawTrackNumber);

            if (parsed.error) {
                return interaction.reply({
                    content: parsed.error,
                    flags: MessageFlags.Ephemeral,
                });
            }
        if (!query) {
            return interaction.reply({
                content: "Usage: `e!playingsingle <playlist URL> [track number]`",
                flags: MessageFlags.Ephemeral,
            });
        }
        if (!Number.isInteger(requestedIndex) || requestedIndex < 1) {
            return interaction.reply({
                content: "Track number must be a positive whole number.",
                flags: MessageFlags.Ephemeral,
            });
        }
        if (!interaction.member?.voice?.channel) {
            return replyNotInVoiceChannel(interaction);
        }

        const selection = await resolvePlaylistSelection(
            client,
            interaction,
            query,
            parsed.options
        );
        const prepared = preparePlaybackTracks(
            selection.tracks.map((track) => ({
                ...track,
                info: {
                    title: track.title,
                    author: track.author,
                    length: 0,
                },
            })),
            selection.playbackOptions || parsed.options
        );
        if (prepared.error) {
            return interaction.reply({
                content: prepared.error,
                flags: MessageFlags.Ephemeral,
            });
        }
        if (!prepared.tracks.length) {
            return interaction.reply({
                content: "No playable tracks were found in that playlist.",
                flags: MessageFlags.Ephemeral,
            });
        }
        const selectedTrack = prepared.tracks[requestedIndex - 1];
        if (!selectedTrack) {
            return interaction.reply({
                content: `Track number must be between 1 and ${prepared.tracks.length}.`,
                flags: MessageFlags.Ephemeral,
            });
        }

        interaction.queryOverride = selectedTrack.uri;
        interaction.playbackOptions =
            selection.playbackOptions || parsed.options;
        try {
            return await playCommand.execute(interaction, client);
        } finally {
            delete interaction.queryOverride;
            delete interaction.playbackOptions;
        }
    },
};
