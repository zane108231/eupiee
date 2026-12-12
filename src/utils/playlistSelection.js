const { randomUUID } = require("crypto");
const { getDB } = require("./database");
const { ActionRowBuilder, StringSelectMenuBuilder, StringSelectMenuOptionBuilder } = require("discord.js");
const { noticePayload } = require("./components");
const { preparePlaybackTracks } = require("./playbackOptions");
const {
    getSpotifyPlaylistId,
    getSpotifyPlaylistPageTracks,
} = require("./spotifyPlaylistSearch");
const {
    getAppleMusicPlaylistId,
    getAppleMusicPlaylist,
} = require("./appleMusicPlaylist");

async function resolvePlaylistSelection(
    client,
    interaction,
    query,
    playbackOptions = {}
) {
    const appleMusicPlaylist = getAppleMusicPlaylistId(query)
        ? await getAppleMusicPlaylist(
              client.riffy,
              interaction.user,
              query.trim()
          )
        : null;
    const result = appleMusicPlaylist || await client.riffy.resolve({
        query: query.trim(),
        source: "spsearch",
        requester: interaction.user,
    });
    const loadType = String(result?.loadType || "").toLowerCase();
    const isPlaylist =
        loadType === "playlist" || loadType === "playlist_loaded";
    let tracks = isPlaylist
        ? (result.tracks || [])
            .filter((track) => track?.info?.uri)
            .map((track) => ({
                uri: track.info.uri,
                sourceName: track.info.sourceName || null,
                title:
                    track.info.spotifyTitle ||
                    track.info.title ||
                    "Unknown track",
                author:
                    track.info.spotifyArtist ||
                    track.info.author ||
                    "Unknown artist",
            }))
        : [];
    let options = playbackOptions;
    if (
        Number(playbackOptions.page) > 1 &&
        tracks.length < Number(playbackOptions.page) * 100 &&
        getSpotifyPlaylistId(query) &&
        !appleMusicPlaylist
    ) {
        const pageTracks = await getSpotifyPlaylistPageTracks(
            client.riffy,
            interaction.user,
            query,
            playbackOptions.page
        );
        tracks = pageTracks.map((track) => ({
            uri: track.info.uri,
            sourceName: track.info.sourceName || null,
            title: track.info.spotifyTitle || track.info.title,
            author: track.info.spotifyArtist || track.info.author,
        }));
        options = { ...playbackOptions };
        delete options.page;
    }

    return {
        name: result?.playlistInfo?.name || null,
        tracks,
        playbackOptions: options,
    };
}

async function createPlaylistSelection(client, interaction, query, playbackOptions = {}) {
    const selection = await resolvePlaylistSelection(
        client,
        interaction,
        query,
        playbackOptions
    );
    if (!selection.tracks.length) return { ...selection, token: null };

    const prepared = preparePlaybackTracks(
        selection.tracks.map((track) => ({
            ...track,
            info: { title: track.title, author: track.author, length: 0 },
        })),
        selection.playbackOptions
    );
    if (prepared.error) {
        return { ...selection, tracks: [], token: null, error: prepared.error };
    }

    const token = randomUUID();
    await getDB().collection("playlistSelections").insertOne({
        token,
        guildId: interaction.guild.id,
        userId: interaction.user.id,
        name: selection.name,
        tracks: prepared.tracks.slice(0, 25).map((track) => ({
            uri: track.uri,
            sourceName: track.sourceName || null,
            title: track.title,
            author: track.author,
        })),
        playbackOptions: selection.playbackOptions,
        expiresAt: new Date(Date.now() + 10 * 60 * 1000),
    });

    return { ...selection, tracks: prepared.tracks, token };
}

function buildPlaylistTrackSelectionPayload(selection) {
    const menu = new StringSelectMenuBuilder()
        .setCustomId(`playlist_track_select:${selection.token}`)
        .setPlaceholder("Select a track to queue")
        .addOptions(
            selection.tracks.slice(0, 25).map((track, index) =>
                new StringSelectMenuOptionBuilder()
                    .setLabel((track.title || `Track ${index + 1}`).slice(0, 100))
                    .setDescription((track.author || "Unknown artist").slice(0, 100))
                    .setValue(String(index))
            )
        );
    return {
        content: `Select one track from **${selection.name || "the playlist"}** (showing up to 25 tracks).`,
        components: [new ActionRowBuilder().addComponents(menu)],
    };
}

async function handlePlaylistSelection(interaction, client) {
    const [, token] = interaction.customId.split(":");
    const selection = await getDB()
        .collection("playlistSelections")
        .findOne({ token, expiresAt: { $gt: new Date() } });
    if (
        !selection ||
        selection.guildId !== interaction.guildId ||
        selection.userId !== interaction.user.id
    ) {
        return interaction.reply({
            content: "This playlist selection has expired or belongs to another user.",
            ephemeral: true,
        });
    }

    const selectedTrack = selection.tracks[Number(interaction.values[0])];
    if (!selectedTrack) {
        return interaction.reply({
            content: "That playlist track is no longer available.",
            ephemeral: true,
        });
    }

    await getDB().collection("playlistSelections").deleteOne({ token });
    const isAppleMusicTrack = ["applemusic", "apple-music"].includes(
        String(selectedTrack.sourceName || "").toLowerCase()
    );
    interaction.queryOverride = isAppleMusicTrack
        ? `${selectedTrack.title} ${selectedTrack.author}`
        : selectedTrack.uri;
    interaction.playbackOptions = {
        ...(selection.playbackOptions || {}),
        ...(isAppleMusicTrack ? { "search-type": "spotify" } : {}),
    };
    try {
        const result = await require("../commands/play").execute(interaction, client);
        if (interaction.playbackQueryQueued) {
            await interaction.message.edit({
                ...noticePayload(
                    `Queued **${selectedTrack.title}** from **${selection.name || "the playlist"}**.`
                ),
                components: [],
            });
        }
        return result;
    } finally {
        delete interaction.queryOverride;
        delete interaction.playbackOptions;
    }
}

module.exports = {
    buildPlaylistTrackSelectionPayload,
    createPlaylistSelection,
    handlePlaylistSelection,
    resolvePlaylistSelection,
};
