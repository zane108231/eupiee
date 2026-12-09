const {
    SlashCommandBuilder,
    MessageFlags,
    EmbedBuilder,
} = require("discord.js");
const { getGuildData, saveGuildData } = require("../utils/mongoGuildData");
const { getEffectiveSessionSettings } = require("../utils/sessionSettings");
const {
    isActivelyPlaying,
    startIfIdle,
    ensurePlayer,
    setAnnounceChannel,
    buildNoBotsAvailablePayload,
} = require("../utils/playback");
const coordinator = require("../utils/mongoCoordinator");
const {
    replyNotInVoiceChannel,
    canUseMusicAction,
    buildMissingPermissionResponse,
} = require("../utils/permissions");
const {
    createCouldNotPlayEmbed,
    getTrackSourceEmojiIconUrl,
} = require("../utils/components");
const {
    getSpotifyTrackDisplayName,
    setTrackDisplayMetadata,
    findSpotifyTrackMetadata,
    applySpotifyTrackMetadata,
    resolveSpotifyTrackAudio,
    buildIdentifiers,
} = require("../utils/search");
const config = require("../../config");
const {
    getSpotifyPlaylistMetadata,
    getSpotifyPlaylistId,
    getSpotifyPlaylistPage,
    getSpotifyPlaylistPageTracks,
    SPOTIFY_PLAYLIST_PAGE_SIZE,
} = require("../utils/spotifyPlaylistSearch");
const {
    getAppleMusicPlaylistId,
    getAppleMusicPlaylist,
} = require("../utils/appleMusicPlaylist");
const { createSearch } = require("../utils/spotifyCatalogSelection");
const { sendPlaybackFailureLog } = require("../services/statusMonitor");
const { getQueueLoopRepeatCount } = require("../utils/queueLoop");
const {
    buildPlaylistTrackSelectionPayload,
    createPlaylistSelection,
} = require("../utils/playlistSelection");
const {
    addPlaybackSlashOptions,
    enqueuePlaybackTracks,
    getSearchSource,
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
    "search",
    "remove",
    "single",
    "select",
    "search-type",
];

// mm:ss, zero padded (03:07)
function fmt(ms) {
    const total = Math.max(0, Math.floor((ms || 0) / 1000));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function matchesBlacklist(value, entries) {
    const normalized = String(value || "").toLocaleLowerCase();
    return entries.some((entry) =>
        normalized.includes(String(entry).toLocaleLowerCase())
    );
}

function isAllowedByTrackSettings(track, settings) {
    const length = Number(track?.info?.length) || 0;
    if (settings.maxTrackLength && length > settings.maxTrackLength) return false;
    if (settings.minTrackLength && length < settings.minTrackLength) return false;
    if (matchesBlacklist(track?.info?.title, settings.blacklistedTitles || [])) return false;
    if (matchesBlacklist(track?.info?.author, settings.blacklistedAuthors || [])) return false;
    return true;
}

function getUserQueueTracks(player, userId) {
    return player.queue.filter(
        (track) => String(track.info?.requester?.id || "") === String(userId)
    );
}

function shuffleQueueSegment(queue, startIndex) {
    const segment = queue.slice(startIndex);
    for (let index = segment.length - 1; index > 0; index--) {
        const swapIndex = Math.floor(Math.random() * (index + 1));
        [segment[index], segment[swapIndex]] = [segment[swapIndex], segment[index]];
    }
    queue.splice(startIndex, segment.length, ...segment);
}

// Find album art on a track, trying every place a Lavalink/Riffy track can store it
function getArtwork(track) {
    const url =
        track?.info?.artworkUrl ||
        track?.info?.thumbnail ||
        track?.pluginInfo?.artworkUrl ||
        track?.pluginInfo?.thumbnail ||
        null;
    return typeof url === "string" && /^https?:\/\//i.test(url) ? url : null;
}

// Time until a track at queue index `index` starts playing
function etaUntilIndex(player, index) {
    let eta = 0;
    if (player.current?.info?.length) {
        eta += Math.max(0, player.current.info.length - (player.position || 0));
    }
    for (let i = 0; i < index; i++) {
        eta += player.queue[i]?.info?.length || 0;
    }
    return eta;
}

function getPlaylistQueueDetails(player, startIndex, wasIdle) {
    if (wasIdle && startIndex === 0) return {};

    const positionIndex =
        wasIdle && startIndex > 0 ? startIndex - 1 : startIndex;
    return {
        eta: formatPlaylistDuration(etaUntilIndex(player, positionIndex)),
        upcomingPosition: positionIndex + 1,
        queuePosition:
            positionIndex +
            (player.current ? 2 : 1) +
            getQueueLoopRepeatCount(player),
    };
}

// "Added Track" embed (matches the reference screenshot)
function buildAddedTrackEmbed(client, user, { trackValue, eta, length, upcomingPos, queuePos, thumbnail, extraField, sourceEmojiIconUrl }) {
    const embed = new EmbedBuilder()
        .setColor(0x2b2d31)
        .setAuthor({
            name: "Added Track",
            iconURL: sourceEmojiIconUrl || client.user.displayAvatarURL(),
        })
        .addFields(
            { name: "Track", value: trackValue, inline: false },
            // Row 1: two fields + blank 3rd column (keeps it 2 columns wide)
            { name: "Estimated time until played", value: eta, inline: true },
            { name: "Track Length", value: length, inline: true },
            { name: "\u200b", value: "\u200b", inline: true },
            // Row 2: two fields + blank 3rd column
            { name: "Position in upcoming", value: upcomingPos, inline: true },
            { name: "Position in queue", value: queuePos, inline: true },
            { name: "\u200b", value: "\u200b", inline: true }
        )
        .setFooter({
            text: `Requested by ${user.username}`,
            iconURL: user.displayAvatarURL(),
        });

    if (extraField) embed.addFields(extraField);
    if (thumbnail) embed.setThumbnail(thumbnail);

    return embed;
}

// Send publicly in the channel (the deferred reply is ephemeral), fall back to the reply if that fails
async function sendPublicEmbed(interaction, embed) {
    if (interaction.replacePlaylistSearchMessage && interaction.message?.edit) {
        try {
            const message = await interaction.message.edit({
                embeds: [embed],
                components: [],
            });
            interaction.playlistSearchMessageUpdated = true;
            await interaction.deleteReply().catch(() => {});
            return message;
        } catch (error) {
            console.error(
                "[euphire] Could not replace playlist search results with the added playlist card:",
                error.message
            );
        }
    }

    try {
        const message = await interaction.channel.send({ embeds: [embed] });
        await interaction.deleteReply().catch(() => {});
        return message;
    } catch (err) {
        await interaction.editReply({ embeds: [embed] });
        return interaction.fetchReply();
    }
}

async function updatePublicEmbed(interaction, message, embed) {
    if (message?.edit) {
        await message.edit({ embeds: [embed], components: [] });
    } else if (interaction.playlistSearchMessageUpdated && interaction.message?.edit) {
        await interaction.message.edit({ embeds: [embed], components: [] });
    } else {
        await interaction.editReply({ embeds: [embed] });
    }
}

function formatPlaylistDuration(ms) {
    const totalSeconds = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function getLoadFailureMessage(exception) {
    if (typeof exception === "string") return exception;
    if (!exception || typeof exception !== "object") return "";
    return [exception.severity, exception.message, exception.cause]
        .filter((value) => typeof value === "string" && value.trim())
        .join(": ")
        .slice(0, 500);
}

function getUrlPlayError(query) {
    if (!/^https?:\/\//i.test(String(query || "").trim())) return null;

    try {
        const hostname = new URL(query.trim()).hostname.toLowerCase();
        if (hostname === "last.fm" || hostname.endsWith(".last.fm")) {
            return "That Last.fm link is an information page, not a playable audio URL. Try a YouTube video or Spotify track link instead.";
        }
    } catch {
        return "That URL could not be played. Try a YouTube video or Spotify track link instead.";
    }

    return "That URL could not be played. Try a YouTube video or Spotify track link instead.";
}

function buildPlayErrorEmbed(track = null, query = null) {
    const urlError = getUrlPlayError(query);
    if (urlError) {
        return new EmbedBuilder()
            .setColor(0xed4245)
            .setDescription(urlError);
    }
    return createCouldNotPlayEmbed(track);
}

function buildAddedPlaylistEmbed(
    client,
    playlist,
    playlistInfo,
    tracks,
    length,
    {
        trackCount = playlist?.trackCount || tracks.length,
        unavailableTrackCount = 0,
        eta,
        upcomingPosition,
        queuePosition,
    } = {}
) {
    const name =
        playlistInfo?.name || playlist?.name || "Unknown Playlist";
    const url = playlist?.url || playlistInfo?.url || "https://open.spotify.com";
    const isSpotifyPlaylist = /open\.spotify\.com\/playlist\//i.test(url);
    const artwork =
        playlist?.artworkUrl ||
        (!isSpotifyPlaylist
            ? playlistInfo?.artworkUrl ||
              playlistInfo?.thumbnail ||
              getArtwork(tracks[0])
            : null);
    const escapedName = name.replace(/[\[\]]/g, "\\$&");
    const embed = new EmbedBuilder()
        .setColor(0x2b2d31)
        .setAuthor({
            name: "Added Playlist",
            iconURL: client.user?.displayAvatarURL?.(),
        })
        .addFields(
            {
                name: "Playlist",
                value: `[${escapedName}](${url})`,
                inline: false,
            },
            {
                name: "Playlist Length",
                value: formatPlaylistDuration(length),
                inline: true,
            },
            {
                name: "Tracks",
                value: String(trackCount),
                inline: true,
            }
        );
    if (eta !== undefined) {
        embed.addFields(
            {
                name: "Estimated time until played",
                value: eta,
                inline: false,
            },
            {
                name: "Position in upcoming",
                value: String(upcomingPosition),
                inline: true,
            },
            {
                name: "Position in queue",
                value: String(queuePosition),
                inline: true,
            }
        );
    }
    if (unavailableTrackCount > 0) {
        embed.addFields({
            name: "Unavailable tracks",
            value: String(unavailableTrackCount),
            inline: true,
        });
    }
    if (playlist?.chunkPageCount > 1) {
        embed.addFields({
            name: "Queued chunk",
            value: `Page ${playlist.chunkPage} of ${playlist.chunkPageCount} (${SPOTIFY_PLAYLIST_PAGE_SIZE} tracks max per page)`,
            inline: true,
        });
    }
    if (artwork && /^https?:\/\//i.test(artwork)) {
        embed.setThumbnail(artwork);
    }
    return embed;
}

async function resolveSpotifyTracksAudio(riffy, tracks, requester, onBatch) {
    for (let offset = 0; offset < tracks.length; offset += 4) {
        const sourceBatch = tracks.slice(offset, offset + 4);
        const batch = await Promise.all(
            sourceBatch.map((track) =>
                resolveSpotifyTrackAudio(riffy, track, requester)
            )
        );
        const playableBatch = batch
            .map((track, index) => {
                if (!track) return null;
                if (sourceBatch[index]?.info?.playbackOptions) {
                    track.info.playbackOptions =
                        sourceBatch[index].info.playbackOptions;
                }
                return track;
            })
            .filter(Boolean);
        const batchFailedCount = batch.length - playableBatch.length;
        if (onBatch) await onBatch(playableBatch, batchFailedCount);
    }
}

async function resolveInitialPlaylistTracks(riffy, tracks, requester) {
    const playableTracks = [];
    let failedTrackCount = 0;
    let nextIndex = 0;

    while (nextIndex < tracks.length && playableTracks.length < 4) {
        const batch = tracks.slice(nextIndex, nextIndex + 4);
        const resolvedBatch = await Promise.all(
            batch.map((track) =>
                resolveSpotifyTrackAudio(riffy, track, requester)
            )
        );
        nextIndex += batch.length;
        failedTrackCount += resolvedBatch.filter((track) => !track).length;

        for (let index = 0; index < resolvedBatch.length; index++) {
            const track = resolvedBatch[index];
            if (!track) continue;
            track.info.requester = requester;
            if (batch[index]?.info?.playbackOptions) {
                track.info.playbackOptions = batch[index].info.playbackOptions;
            }
            setTrackDisplayMetadata(track, null);
            playableTracks.push(track);
        }
    }

    return { playableTracks, failedTrackCount, nextIndex };
}

module.exports = {
    aliases: ["p"],
    resolveInitialPlaylistTracks,
    resolveSpotifyTrackAudio,
    data: addPlaybackSlashOptions(
        new SlashCommandBuilder()
            .setName("play")
            .setDescription("Play a song or add it to the queue")
            .addStringOption((opt) =>
                opt.setName("query").setDescription("Song name or URL").setRequired(true)
            ),
        PLAYBACK_OPTIONS
    ),

    async execute(interaction, client) {
        const parsedArguments = readPlaybackArguments(
            interaction,
            PLAYBACK_OPTIONS
        );
        const query = parsedArguments.query;
        const playbackOptions = parsedArguments.options;
        if (parsedArguments.error) {
            return interaction.reply({
                content: parsedArguments.error,
                flags: MessageFlags.Ephemeral,
            });
        }
        if (!query) {
            return interaction.reply({
                content: "Usage: `e!play <search term | url>`",
                flags: MessageFlags.Ephemeral,
            });
        }
        const member = interaction.member;

        if (!member.voice?.channel) {
            return replyNotInVoiceChannel(interaction);
        }

        const voiceChannelId = member.voice.channel.id;
        const userId = interaction.user.id;

        // Check if there's an existing session for this voice channel
        const sessionOwner = coordinator.getSessionOwner(voiceChannelId);

        if (sessionOwner) {
            // Session exists - anyone can add songs
            // Only DJ restrictions apply to skip, stop, remove, etc.
            const ownerClient = coordinator.getClient(sessionOwner);
            if (ownerClient && ownerClient !== client) {
                // This command was handled by the wrong bot, but the router should have caught this
                // Just in case, return here to prevent duplicate handling
                return;
            }
        } else {
            // No session exists - reserve THIS bot if available
            console.log(`[euphire] No session exists for voice channel ${voiceChannelId}, checking if bot ${client.botId} is available...`);

            // First check if this bot is available in this guild
            if (coordinator.isBotAvailable(client.botId, interaction.guild.id)) {
                // This bot is available - reserve it directly
                const reserved = await coordinator.reserveSpecificBot(voiceChannelId, userId, client.botId, interaction.guild.id);
                if (reserved) {
                    console.log(`[euphire] Reserved this bot ${client.botId} for voice channel ${voiceChannelId}`);
                    // Proceed with this bot
                } else {
                    // Failed to reserve (race condition or error)
                    console.log(`[euphire] Failed to reserve bot ${client.botId}`);
                    return interaction.reply({
                        content: "❌ Failed to allocate a bot. Please try again.",
                        flags: MessageFlags.Ephemeral,
                    });
                }
            } else {
                // This bot is not available - check if it's the designated main bot for this guild
                const firstBotInGuild = coordinator.getFirstBotInGuild(interaction.guild.id);
                if (client.botId === firstBotInGuild) {
                    // Designated bot should only show error if NO bots are available at all in this guild
                    const anyAvailable = coordinator.hasAnyAvailableBot(interaction.guild.id);
                    console.log(`[euphire] Guild bot ${client.botId} is not available, anyAvailable=${anyAvailable}`);

                    if (!anyAvailable) {
                        // No bots available - show error
                        console.log(`[euphire] NO bots available in guild ${interaction.guild.id}, showing error message`);
                        return interaction.reply({
                            ...buildNoBotsAvailablePayload(),
                            flags: MessageFlags.Ephemeral,
                        });
                    } else {
                        // Other bots are available - they will handle it
                        console.log(`[euphire] Other bots are available (${anyAvailable}), primary bot returning silently`);
                        return;
                    }
                } else {
                    // Secondary bot - silently return
                    console.log(`[euphire] Secondary bot ${client.botId} is not available, returning silently`);
                    return;
                }
            }
        }

        if (!interaction.deferred && !interaction.replied) {
            await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        }

        const guildData = getGuildData(interaction.guild.id);
        const settings = getEffectiveSessionSettings(
            guildData,
            userId,
            voiceChannelId
        );

        let player;
        let failureTrack = null;
        try {
            player = await ensurePlayer(client, {
                guildId: interaction.guild.id,
                voiceChannelId: voiceChannelId,
                voiceChannelObject: member.voice.channel,
                textChannelId: interaction.channel.id,
                volume: settings.defaultVolume,
                requesterId: interaction.user.id,
            });
            guildData.cannotSendPlayer = false;
            if (!sessionOwner) {
                player.autoplayEnabled = settings.defaultAutoplay;
                player.autoplayRequesterId = settings.defaultAutoplay
                    ? userId
                    : null;
                player.setLoop(
                    settings.defaultRepeatQueue ? "queue" : "none"
                );
                guildData.shuffleRepeat = settings.defaultShuffleRepeat;
                guildData.removeAfterPlayed = settings.defaultRemoveAfterPlayed;
                await saveGuildData(interaction.guild.id, guildData);
            }
            setAnnounceChannel(player, guildData, interaction.channel.id);

            // Mark bot as active once player is created
            await coordinator.markBotActive(client.botId, voiceChannelId);
            coordinator.setSessionChannel(voiceChannelId, interaction.channel.id);
            if (!sessionOwner) {
                coordinator.setSessionDJ(voiceChannelId, interaction.user.id);
                guildData.djOwnerId = interaction.user.id;
                await saveGuildData(interaction.guild.id, guildData);
            }
        } catch (err) {
            console.error("[euphire] Failed to create player:", err);
            await coordinator.releaseBot(voiceChannelId, client.botId);
            return interaction.editReply({
                content:
                    err.code === "VOICE_CHANNEL_PERMISSION_MISSING"
                        ? err.message
                        : "❌ Could not join your voice channel. Try again in a moment.",
            });
        }

        const trimmedQuery = query.trim();
        const isSpotifyUrl =
            /^https?:\/\/(?:www\.)?open\.spotify\.com\//i.test(trimmedQuery);
        const isSpotifyPlaylistUrl = Boolean(
            getSpotifyPlaylistId(trimmedQuery)
        );
        const requestedPlaylistPage = Number(playbackOptions.page) || 1;
        const isAppleMusicPlaylist = Boolean(
            getAppleMusicPlaylistId(trimmedQuery)
        );
        const isUrl = /^https?:\/\//i.test(trimmedQuery);
        const searchSource = isUrl && !isSpotifyUrl && !isAppleMusicPlaylist
            ? "ytsearch"
            : getSearchSource(
                  playbackOptions["search-type"],
                  settings.searchType === "soundcloud" ? "scsearch" : "spsearch"
              );
        const attemptedSearches = buildIdentifiers(trimmedQuery, searchSource);

        try {
            let spotifyPlaylistPage = null;
            let spotifyPlaylistPageError = null;
            if (isSpotifyPlaylistUrl && !playbackOptions.select) {
                try {
                    spotifyPlaylistPage = await getSpotifyPlaylistPage(
                        client.riffy,
                        interaction.user,
                        trimmedQuery,
                        requestedPlaylistPage
                    );
                } catch (error) {
                    spotifyPlaylistPageError = error;
                    console.warn(
                        `[euphire] Could not load Spotify playlist page ${requestedPlaylistPage}; falling back to Lavalink resolution:`,
                        error.message
                    );
                }
            }

            const result = isAppleMusicPlaylist
                ? await getAppleMusicPlaylist(
                      client.riffy,
                      interaction.user,
                      trimmedQuery
                  )
                : spotifyPlaylistPage
                  ? {
                        loadType: "playlist",
                        tracks: spotifyPlaylistPage.tracks,
                        playlistInfo: spotifyPlaylistPage.playlistInfo,
                    }
                  : await client.riffy.resolve({
                        query: trimmedQuery,
                        source: searchSource,
                        requester: interaction.user,
                    });

            const { loadType, tracks, playlistInfo, exception } = result;
            if (
                isSpotifyPlaylistUrl &&
                spotifyPlaylistPageError &&
                ![
                    "playlist",
                    "playlist_loaded",
                    "PLAYLIST_LOADED",
                ].includes(loadType)
            ) {
                return interaction.editReply({
                    content: `Could not load Spotify playlist page ${requestedPlaylistPage}: ${spotifyPlaylistPageError.message}`,
                });
            }

            // Handle all Lavalink v3 + v4 loadType variants
            if (
                loadType === "playlist" ||
                loadType === "playlist_loaded" ||
                loadType === "PLAYLIST_LOADED"
            ) {
                if (!(await canUseMusicAction(member, player, "add playlist"))) {
                    return interaction.editReply(
                        buildMissingPermissionResponse("add playlist", "session")
                    );
                }
                if (playbackOptions.select && playbackOptions.single) {
                    return interaction.editReply({
                        content: "Use either `--select` or `--single`, not both.",
                    });
                }
                if (playbackOptions.select) {
                    const selection = await createPlaylistSelection(
                        client,
                        interaction,
                        trimmedQuery,
                        playbackOptions
                    );
                    if (selection.error) {
                        return interaction.editReply({
                            content: selection.error,
                        });
                    }
                    if (!selection.tracks.length) {
                        return interaction.editReply({
                            content: "No playable tracks were found in that playlist.",
                        });
                    }
                    return interaction.editReply(
                        buildPlaylistTrackSelectionPayload(selection)
                    );
                }

                let playlistTracks = tracks || [];
                let playlistOptions = playbackOptions;
                const requestedPage = requestedPlaylistPage;
                if (
                    requestedPage > 1 &&
                    isSpotifyPlaylistUrl &&
                    !spotifyPlaylistPage &&
                    playlistTracks.length < requestedPage * SPOTIFY_PLAYLIST_PAGE_SIZE
                ) {
                    try {
                        playlistTracks = await getSpotifyPlaylistPageTracks(
                            client.riffy,
                            interaction.user,
                            trimmedQuery,
                            requestedPage
                        );
                        playlistOptions = { ...playbackOptions };
                        delete playlistOptions.page;
                    } catch (error) {
                        return interaction.editReply({
                            content: `Could not load Spotify playlist page ${requestedPage}: ${error.message}`,
                        });
                    }
                } else if (isSpotifyPlaylistUrl) {
                    playlistTracks = spotifyPlaylistPage
                        ? spotifyPlaylistPage.tracks
                        : playlistTracks.slice(
                              (requestedPage - 1) *
                                  SPOTIFY_PLAYLIST_PAGE_SIZE,
                              requestedPage * SPOTIFY_PLAYLIST_PAGE_SIZE
                          );
                    playlistOptions = { ...playbackOptions };
                    delete playlistOptions.page;
                }
                const preparedPlaylist = preparePlaybackTracks(
                    playlistTracks,
                    playlistOptions
                );
                if (preparedPlaylist.error) {
                    return interaction.editReply({
                        content: preparedPlaylist.error,
                    });
                }
                const addedTracks = [];
                let failedTrackCount = 0;
                const userTracks = getUserQueueTracks(player, userId);
                const userTrackLimit = settings.maxUserTracks != null
                    ? Math.max(0, settings.maxUserTracks - userTracks.length)
                    : Infinity;
                const playlistTrackLimit = settings.maxPlaylistTracks ?? Infinity;
                const permittedTracks = [];
                let permittedUserLength = userTracks.reduce(
                    (total, track) => total + (Number(track.info?.length) || 0),
                    0
                );
                let permittedLength = 0;
                for (const track of preparedPlaylist.tracks) {
                    if (!isAllowedByTrackSettings(track, settings)) continue;
                    if (permittedTracks.length >= Math.min(userTrackLimit, playlistTrackLimit)) break;
                    const length = Number(track.info?.length) || 0;
                    if (
                        settings.maxPlaylistLength &&
                        permittedLength + length > settings.maxPlaylistLength
                    ) {
                        break;
                    }
                    if (
                        settings.maxUserTracksLength != null &&
                        permittedUserLength + length > settings.maxUserTracksLength
                    ) {
                        break;
                    }
                    permittedTracks.push(track);
                    permittedLength += length;
                    permittedUserLength += length;
                }
                const playlistLength = permittedTracks.reduce(
                    (total, track) => total + (track.info.length || 0),
                    0
                );

                const wasIdle = !isActivelyPlaying(player);
                const startIndex = player.queue.length;
                const orderedTracks = permittedTracks;
                if (!orderedTracks.length) {
                    return interaction.editReply({
                        content: "❌ No tracks in this playlist meet the current server settings.",
                    });
                }
                const initialPlaylistBatch =
                    await resolveInitialPlaylistTracks(
                        client.riffy,
                        orderedTracks,
                        interaction.user
                    );
                failedTrackCount = initialPlaylistBatch.failedTrackCount;
                let queuedTrackCount = 0;
                const insertionIndex =
                    playbackOptions.insert || playbackOptions.now ? 0 : startIndex;
                for (const track of initialPlaylistBatch.playableTracks) {
                    if (playbackOptions.insert || playbackOptions.now) {
                        player.queue.splice(insertionIndex + queuedTrackCount, 0, track);
                    } else {
                        player.queue.add(track);
                    }
                    queuedTrackCount++;
                    addedTracks.push(track.info.title || "Unknown");
                }
                if (settings.defaultSelectRandom) {
                    shuffleQueueSegment(player.queue, insertionIndex);
                }

                if (initialPlaylistBatch.playableTracks.length === 0) {
                    return interaction.editReply({
                        content: tracks.length > 0
                            ? `❌ None of the ${tracks.length} playlist tracks had a matching YouTube result.`
                            : "❌ This playlist has no tracks to play.",
                    });
                }

                interaction.playbackQueryQueued = addedTracks.length > 0;
                if (playbackOptions.leaveAfterQueueEnd) {
                    player.leaveAfterQueueEnd = true;
                }
                if (interaction.playbackQueryQueued && interaction.onPlaybackQueued) {
                    await interaction.onPlaybackQueued(interaction, client);
                }
                if (playbackOptions.now && !wasIdle) player.stop();
                await startIfIdle(player);

                const selectedPlaylist = interaction.playlistSearchSelection;
                let spotifyPlaylistMetadata = null;
                if (isSpotifyUrl && !selectedPlaylist?.artworkUrl) {
                    try {
                        spotifyPlaylistMetadata =
                            await getSpotifyPlaylistMetadata(trimmedQuery);
                    } catch (error) {
                        console.warn(
                            `[euphire] Could not fetch Spotify playlist artwork for "${trimmedQuery}":`,
                            error.message
                        );
                    }
                }
                const playlistCardData = {
                    name:
                        selectedPlaylist?.name ||
                        spotifyPlaylistMetadata?.name ||
                        playlistInfo?.name ||
                        "Unknown Playlist",
                    url:
                        selectedPlaylist?.url ||
                        spotifyPlaylistMetadata?.url ||
                        playlistInfo?.url ||
                        (isSpotifyUrl ? trimmedQuery : "https://open.spotify.com"),
                    artworkUrl:
                        selectedPlaylist?.artworkUrl ||
                        spotifyPlaylistMetadata?.artworkUrl ||
                        (!isSpotifyUrl
                            ? playlistInfo?.artworkUrl ||
                              playlistInfo?.thumbnail ||
                              getArtwork(orderedTracks[0])
                            : null),
                    trackCount:
                        selectedPlaylist?.trackCount ||
                        playlistInfo?.trackCount ||
                        Number(playlistInfo?.tracks?.total) ||
                        spotifyPlaylistMetadata?.trackCount ||
                        tracks.length,
                };
                playlistCardData.trackCount = Number(playlistCardData.trackCount);
                if (
                    isSpotifyPlaylistUrl &&
                    playlistCardData.trackCount > SPOTIFY_PLAYLIST_PAGE_SIZE
                ) {
                    playlistCardData.chunkPage = requestedPage;
                    playlistCardData.chunkPageCount = Math.ceil(
                        playlistCardData.trackCount /
                            SPOTIFY_PLAYLIST_PAGE_SIZE
                    );
                }
                const initialEmbed = buildAddedPlaylistEmbed(
                    client,
                    playlistCardData,
                    playlistInfo,
                    orderedTracks,
                    playlistLength,
                    getPlaylistQueueDetails(player, insertionIndex, wasIdle)
                );
                const progressMessage = await sendPublicEmbed(
                    interaction,
                    initialEmbed
                );

                const remainingTracks = orderedTracks.slice(
                    initialPlaylistBatch.nextIndex
                );
                const playlistResolution = (async () => {
                    try {
                        await resolveSpotifyTracksAudio(
                            client.riffy,
                            remainingTracks,
                            interaction.user,
                            async (playableBatch, batchFailedCount) => {
                                failedTrackCount += batchFailedCount;
                                for (const track of playableBatch) {
                                    track.info.requester = interaction.user;
                                    setTrackDisplayMetadata(track, null);
                                    if (playbackOptions.insert || playbackOptions.now) {
                                        player.queue.splice(
                                            insertionIndex + queuedTrackCount,
                                            0,
                                            track
                                        );
                                    } else {
                                        player.queue.add(track);
                                    }
                                    queuedTrackCount++;
                                    addedTracks.push(track.info.title || "Unknown");
                                }
                                if (settings.defaultSelectRandom) {
                                    shuffleQueueSegment(player.queue, insertionIndex);
                                }
                            }
                        );

                        if (failedTrackCount) {
                            console.warn(
                                `[euphire] Spotify playlist "${playlistCardData.name}" had ${failedTrackCount} track(s) without a matching YouTube result.`
                            );
                        }
                        const finalEmbed = buildAddedPlaylistEmbed(
                            client,
                            playlistCardData,
                            playlistInfo,
                            orderedTracks,
                            playlistLength,
                            {
                                ...getPlaylistQueueDetails(
                                    player,
                                    insertionIndex,
                                    wasIdle
                                ),
                                trackCount: playlistCardData.trackCount,
                                unavailableTrackCount: isSpotifyPlaylistUrl
                                    ? failedTrackCount
                                    : Math.max(
                                          failedTrackCount,
                                          playlistCardData.trackCount -
                                              addedTracks.length
                                      ),
                            }
                        );
                        await updatePublicEmbed(
                            interaction,
                            progressMessage,
                            finalEmbed
                        );
                    } catch (error) {
                        console.error(
                            `[euphire] Failed to finish queueing Spotify playlist "${playlistInfo?.name || playlistCardData.name}":`,
                            error
                        );
                        const failedEmbed = buildAddedPlaylistEmbed(
                            client,
                            playlistCardData,
                            playlistInfo,
                            orderedTracks,
                            playlistLength,
                            {
                                ...getPlaylistQueueDetails(
                                    player,
                                    insertionIndex,
                                    wasIdle
                                ),
                                trackCount: playlistCardData.trackCount,
                                unavailableTrackCount: isSpotifyPlaylistUrl
                                    ? failedTrackCount
                                    : Math.max(
                                          failedTrackCount,
                                          playlistCardData.trackCount -
                                              addedTracks.length
                                      ),
                            }
                        );
                        await updatePublicEmbed(
                            interaction,
                            progressMessage,
                            failedEmbed
                        ).catch((editError) => {
                            console.error(
                                "[euphire] Could not update playlist queue status:",
                                editError.message
                            );
                        });
                    }
                })();
                if (!client._pendingPlaybackTasks) {
                    client._pendingPlaybackTasks = new Set();
                }
                client._pendingPlaybackTasks.add(playlistResolution);
                playlistResolution.then(
                    () => client._pendingPlaybackTasks.delete(playlistResolution),
                    () => client._pendingPlaybackTasks.delete(playlistResolution)
                );
            } else if (
                loadType === "search" ||
                loadType === "track" ||
                loadType === "SEARCH_RESULT" ||
                loadType === "TRACK_LOADED"
            ) {
                if (!(await canUseMusicAction(member, player, "add track"))) {
                    return interaction.editReply(
                        buildMissingPermissionResponse("add track", "session")
                    );
                }
                if (playbackOptions.search && tracks.length > 1) {
                    const preparedResults = preparePlaybackTracks(
                        tracks,
                        playbackOptions
                    );
                    if (preparedResults.error) {
                        return interaction.editReply({
                            content: preparedResults.error,
                        });
                    }
                    return createSearch(
                        interaction,
                        "spotify-track-search",
                        trimmedQuery,
                        preparedResults.tracks.map((resultTrack) => ({
                            name:
                                resultTrack.info.spotifyTitle ||
                                resultTrack.info.title ||
                                "Unknown track",
                            artist:
                                resultTrack.info.spotifyArtist ||
                                resultTrack.info.author ||
                                "Unknown artist",
                            url: resultTrack.info.uri || null,
                            query: `${resultTrack.info.spotifyTitle || resultTrack.info.title || ""} ${resultTrack.info.spotifyArtist || resultTrack.info.author || ""}`.trim(),
                            durationMs: resultTrack.info.length || 0,
                        })),
                        playbackOptions
                    );
                }

                if (playbackOptions.all) {
                    const resolvedTracks = [];
                    for (const candidate of tracks) {
                        const resolvedTrack = await resolveSpotifyTrackAudio(
                            client.riffy,
                            candidate,
                            interaction.user
                        );
                        if (!resolvedTrack) continue;
                        setTrackDisplayMetadata(
                            resolvedTrack,
                            isSpotifyUrl ? null : trimmedQuery
                        );
                        resolvedTrack.info.requester = interaction.user;
                        if (isAllowedByTrackSettings(resolvedTrack, settings)) {
                            resolvedTracks.push(resolvedTrack);
                        }
                    }

                    const prepared = preparePlaybackTracks(
                        resolvedTracks,
                        playbackOptions
                    );
                    if (prepared.error) {
                        return interaction.editReply({ content: prepared.error });
                    }
                    const userTracks = getUserQueueTracks(player, userId);
                    if (
                        settings.maxUserTracks != null &&
                        userTracks.length + prepared.tracks.length >
                            settings.maxUserTracks
                    ) {
                        return interaction.editReply({
                            content: `❌ You have reached the limit of ${settings.maxUserTracks} queued tracks.`,
                        });
                    }
                    const queuedLength = prepared.tracks.reduce(
                        (total, queuedTrack) =>
                            total + (Number(queuedTrack.info?.length) || 0),
                        0
                    );
                    const existingLength = userTracks.reduce(
                        (total, queuedTrack) =>
                            total + (Number(queuedTrack.info?.length) || 0),
                        0
                    );
                    if (
                        settings.maxUserTracksLength &&
                        existingLength + queuedLength >
                            settings.maxUserTracksLength
                    ) {
                        return interaction.editReply({
                            content: "❌ These tracks would exceed your queued playback-time limit.",
                        });
                    }

                    enqueuePlaybackTracks(
                        player,
                        prepared.tracks,
                        playbackOptions
                    );
                    if (playbackOptions.leaveAfterQueueEnd) {
                        player.leaveAfterQueueEnd = true;
                    }
                    interaction.playbackQueryQueued = true;
                    if (interaction.onPlaybackQueued) {
                        await interaction.onPlaybackQueued(interaction, client);
                    }
                    await startIfIdle(player);
                    return interaction.editReply({
                        content: `Added **${prepared.tracks.length}** tracks to the queue.`,
                    });
                }

                let track = tracks[0];
                failureTrack = track || null;
                if (!track) {
                    void sendPlaybackFailureLog({
                        client,
                        context: interaction,
                        query: trimmedQuery,
                        reason: "Search returned no track.",
                        searchSource,
                        attemptedSearches,
                        loadType,
                        error: exception,
                    });
                    return interaction.editReply({
                        embeds: [buildPlayErrorEmbed(null, trimmedQuery)],
                    });
                }

                const youtubeSearches = [];
                track = await resolveSpotifyTrackAudio(
                    client.riffy,
                    track,
                    interaction.user,
                    { onYoutubeSearch: (identifier) => youtubeSearches.push(identifier) }
                );
                if (!track) {
                    sendPlaybackFailureLog({
                        client,
                        context: interaction,
                        query: trimmedQuery,
                        reason: "A search result was found, but no playable YouTube audio match was found.",
                        searchSource,
                        attemptedSearches: youtubeSearches.length
                            ? youtubeSearches
                            : attemptedSearches,
                        loadType,
                        track: failureTrack,
                    });
                    return interaction.editReply({
                        embeds: [buildPlayErrorEmbed(failureTrack, trimmedQuery)],
                    });
                }
                failureTrack = track;

                setTrackDisplayMetadata(
                    track,
                    isSpotifyUrl ? null : trimmedQuery
                );
                if (!isUrl || isSpotifyUrl) {
                    const spotifyMetadata = await findSpotifyTrackMetadata(
                        client.riffy,
                        track,
                        interaction.user
                    );
                    applySpotifyTrackMetadata(track, spotifyMetadata);
                }

                track.info.requester = interaction.user;
                const preparedTrack = preparePlaybackTracks(
                    [track],
                    playbackOptions
                );
                if (preparedTrack.error) {
                    return interaction.editReply({
                    content: preparedTrack.error,
                    });
                }
                track = preparedTrack.tracks[0];
                if (!isAllowedByTrackSettings(track, settings)) {
                    return interaction.editReply({
                        content: "❌ This track is blocked by the current server settings.",
                    });
                }
                const currentUserTracks = getUserQueueTracks(player, userId);
                if (
                    settings.maxUserTracks != null &&
                    currentUserTracks.length >= settings.maxUserTracks
                ) {
                    return interaction.editReply({
                        content: `❌ You have reached the limit of ${settings.maxUserTracks} queued tracks.`,
                    });
                }
                if (
                    settings.maxUserTracksLength &&
                    currentUserTracks.reduce(
                        (total, queuedTrack) => total + (Number(queuedTrack.info?.length) || 0),
                        0
                    ) + (Number(track.info.length) || 0) > settings.maxUserTracksLength
                ) {
                    return interaction.editReply({
                        content: "❌ This track would exceed your queued playback-time limit.",
                    });
                }
                const shouldStart = !isActivelyPlaying(player);
                enqueuePlaybackTracks(player, [track], playbackOptions);
                if (playbackOptions.leaveAfterQueueEnd) {
                    player.leaveAfterQueueEnd = true;
                }
                interaction.playbackQueryQueued = true;
                if (interaction.onPlaybackQueued) {
                    await interaction.onPlaybackQueued(interaction, client);
                }

                await startIfIdle(player);

                // Search selections replace their result list even when playback starts immediately.
                if (!shouldStart || interaction.replacePlaylistSearchMessage) {
                    const queueLength = player.queue.length; // includes the track just added

                    // Remaining time of current song + every queued song before the new one
                    const eta = etaUntilIndex(player, queueLength - 1);

                    const upcomingPos = queueLength === 1 ? "Next" : String(queueLength);
                    const queuePos = String(
                        queueLength + 1 + getQueueLoopRepeatCount(player)
                    );
                    const displayName = getSpotifyTrackDisplayName(track);

                    const embed = buildAddedTrackEmbed(client, interaction.user, {
                        sourceEmojiIconUrl: getTrackSourceEmojiIconUrl(
                            client,
                            player,
                            track
                        ),
                        trackValue: track.info.spotifyUrl
                            ? `[${displayName}](${track.info.spotifyUrl})`
                            : displayName,
                        eta: fmt(eta),
                        length: fmt(track.info.length),
                        upcomingPos,
                        queuePos,
                        thumbnail:
                            track.info.spotifyArtworkUrl ||
                            (isSpotifyUrl ? getArtwork(track) : null),
                    });

                    await sendPublicEmbed(interaction, embed);
                } else {
                    await interaction.deleteReply().catch(() => {});
                }
            } else {
                const failure = getLoadFailureMessage(exception);
                console.warn(
                    `[euphire] No playable results for "${query}" (loadType: ${loadType})${failure ? `: ${failure}` : ""}`
                );
                sendPlaybackFailureLog({
                    client,
                    context: interaction,
                    query: trimmedQuery,
                    reason: failure || "No playable source was returned for this search.",
                    searchSource,
                    attemptedSearches,
                    loadType,
                    error: exception,
                });
                return interaction.editReply({
                    embeds: [buildPlayErrorEmbed(null, trimmedQuery)],
                });
            }
        } catch (error) {
            console.error("[euphire] Play error:", error.message);
            sendPlaybackFailureLog({
                client,
                context: interaction,
                query,
                reason: "An error occurred while resolving or queueing this search.",
                searchSource,
                attemptedSearches,
                track: failureTrack,
                error,
            });
            return interaction.editReply({
                embeds: [buildPlayErrorEmbed(failureTrack, query)],
            });
        }
    },
};