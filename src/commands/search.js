const { SlashCommandBuilder, MessageFlags } = require("discord.js");
const { resolveTracks, getSpotifyTrackUrl } = require("../utils/search");
const { createSearch } = require("../utils/spotifyCatalogSelection");
const { createErrorEmbed } = require("../utils/components");
const {
    addPlaybackSlashOptions,
    getSearchSource,
    readPlaybackArguments,
} = require("../utils/playbackOptions");
const playCommand = require("./play");

const PLAYBACK_OPTIONS = [
    "start",
    "end",
    "insert",
    "now",
    "remove",
    "all",
    "search-type",
];

module.exports = {
    data: addPlaybackSlashOptions(
        new SlashCommandBuilder()
            .setName("search")
            .setDescription("Search tracks and choose one to play")
            .addStringOption((option) =>
                option
                    .setName("query")
                    .setDescription("Track name, artist, or both")
                    .setRequired(true)
            ),
        PLAYBACK_OPTIONS
    ),

    async execute(interaction, client) {
        const parsed = readPlaybackArguments(
            interaction,
            PLAYBACK_OPTIONS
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
                content: "Usage: `e!search <track or artist>`",
                flags: MessageFlags.Ephemeral,
            });
        }
        if (/^https?:\/\//i.test(query)) {
            interaction.queryOverride = query;
            interaction.playbackOptions = parsed.options;
            try {
                return await playCommand.execute(interaction, client);
            } finally {
                delete interaction.queryOverride;
                delete interaction.playbackOptions;
            }
        }

        if (parsed.options.all) {
            interaction.queryOverride = query;
            interaction.playbackOptions = {
                ...parsed.options,
                all: true,
            };
            try {
                return await playCommand.execute(interaction, client);
            } finally {
                delete interaction.queryOverride;
                delete interaction.playbackOptions;
            }
        }

        if (!interaction.deferred && !interaction.replied) {
            await interaction.deferReply();
        }
        try {
            const source = getSearchSource(
                parsed.options["search-type"],
                "spsearch"
            );
            const result = await resolveTracks(client.riffy, {
                query,
                source,
                strictSource: true,
                requester: interaction.user,
            });
            const tracks = result.tracks.map((track) => ({
                name:
                    track.info.spotifyTitle ||
                    track.info.title ||
                    "Unknown track",
                artist:
                    track.info.spotifyArtist ||
                    track.info.author ||
                    "Unknown artist",
                url: track.info.uri || getSpotifyTrackUrl(track),
                query: `${track.info.spotifyTitle || track.info.title || ""} ${track.info.spotifyArtist || track.info.author || ""}`.trim(),
                durationMs: track.info.length || 0,
            }));
            if (!tracks.length) {
                return interaction.editReply({
                    embeds: [createErrorEmbed("No results ⛔")],
                    components: [],
                });
            }
            return await createSearch(
                interaction,
                "spotify-track-search",
                query,
                tracks,
                parsed.options
            );
        } catch (error) {
            console.error("[euphire] Spotify track search failed:", error);
            return interaction.editReply({
                embeds: [
                    createErrorEmbed(
                        "Spotify track search is temporarily unavailable. Please try again later."
                    ),
                ],
                components: [],
            });
        }
    },
};
