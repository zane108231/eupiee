const { MessageFlags, AttachmentBuilder, ContainerBuilder, TextDisplayBuilder, EmbedBuilder, ChannelType } = require("discord.js");
const { getGuildData, saveGuildData, clearUpdateInterval } = require("../utils/mongoGuildData");
const { getEffectiveSessionSettings } = require("../utils/sessionSettings");
const { getUserData } = require("../utils/mongoUserData");
const {
    createNowPlayingContainer,
    createCouldNotPlayEmbed,
    getCouldNotPlayDescription,
    getTrackSourceEmoji,
    getTrackSourceEmojiSeparator,
} = require("../utils/components");
const { recordIncident } = require("../utils/incidents");
const {
    markPlayerIdle,
    markPlayerTrackStarted,
    markPlayerTrackEnded,
    markIntentionalDisconnect,
    clearPlayerIdleTimeout,
    clearPlayerPauseTimeout,
    setPlayerIdleTimeout,
    markPlayerPositionUpdated,
    setTrackPlaybackEndTimer,
} = require("../utils/playback");
const { getHumanVoiceMembers } = require("../utils/voiceMembers");
const { handleQueueLoopTrackEnd } = require("../utils/queueLoop");
const { startSession, updateSessionProgress, endSession, addSessionParticipant, removeSessionParticipant } = require("../utils/mongoStats");
const { startPlayerTracking, stopPlayerTracking } = require("../utils/modelMilestones");
const { updateNowPlaying, scrobble } = require("../utils/lastfm");
const { sendLavalinkNodeStatus } = require("../services/statusMonitor");
const {
    getSpotifyTrackDisplayName,
    getSpotifyTrackDisplayParts,
    getSpotifyTrackFailureName,
    getTrackAnnouncementUrl,
    findSpotifyTrackMetadata,
    applySpotifyTrackMetadata,
    cleanDisplayTitle,
    cleanDisplayArtist,
} = require("../utils/search");
const coordinator = require("../utils/mongoCoordinator");
const config = require("../../config");

// Store scrobble timers per user (userId -> timeout)
const scrobbleTimers = new Map();
const trackErrorNotices = new Map();
const lastfmLoginPromptCooldowns = new Map();
const LASTFM_LOGIN_PROMPT_COOLDOWN_MS = 24 * 60 * 60 * 1000;

const UPDATE_INTERVAL_MS = 30 * 1000; // Increased to 30 seconds to reduce CPU load
const voiceChannelMonitoringIntervals = new Map();
const VOICE_CHANNEL_MONITOR_INTERVAL_MS = 5000;

function queueTrackErrorNotice(channel, guildId, track) {
    let notice = trackErrorNotices.get(guildId);
    if (!notice) {
        notice = { tracks: [], timer: null };
        trackErrorNotices.set(guildId, notice);
    }

    const trackName = track ? getSpotifyTrackFailureName(track) : null;
    const spotifyUrl = track ? getSpotifyTrackUrl(track) : null;
    const trackKey = spotifyUrl || trackName;
    if (
        trackKey &&
        !notice.tracks.some(
            (failedTrack) =>
                (getSpotifyTrackUrl(failedTrack) ||
                    getSpotifyTrackFailureName(failedTrack)) === trackKey
        )
    ) {
        notice.tracks.push(track);
    }
    clearTimeout(notice.timer);
    notice.timer = setTimeout(() => {
        trackErrorNotices.delete(guildId);
        const failures = notice.tracks
            .slice(0, 5)
            .map(getCouldNotPlayDescription);
        if (!failures.length) {
            failures.push("Could not find any audio source");
        }
        const omittedCount = Math.max(0, notice.tracks.length - 5);
        if (omittedCount) {
            failures.push(
                `Could not find any audio source for ${omittedCount} more track(s)`
            );
        }
        const embed = createCouldNotPlayEmbed(notice.tracks[0]);
        embed.setDescription(failures.join("\n"));
        channel.send({ embeds: [embed] }).catch((error) => {
            console.error("[euphire] Failed to send track error summary:", error.message);
        });
    }, 5000);
    notice.timer.unref?.();
}

/**
 * Helper: edit the existing player message or send a new one (never duplicates)
 */
function isMissingPermissions(err) {
    const code = err?.code;
    const msg = String(err?.message || "");
    return code === 50013 || msg.includes("Missing Permissions") || msg.includes("Missing Access");
}

async function sendQueueEmptyNotice(
    channel,
    guildId,
    voiceChannelId,
    client,
    guildData
) {
    if (!channel) return;
    const settings = getEffectiveSessionSettings(
        guildData || getGuildData(guildId),
        coordinator.getSessionDJ(voiceChannelId),
        voiceChannelId
    );
    if (!settings.voiceAnnounce) return;
    
    // Check if this bot is the session owner for this voice channel
    const sessionOwner = coordinator.resolveSessionOwner(voiceChannelId, client.guilds.cache.get(guildId));
    if (sessionOwner && sessionOwner !== client.botId) {
        // Another bot owns this session, don't send duplicate message
        console.log(`[euphire] Skipping queue empty notice - bot ${client.botId} is not the session owner (owner: ${sessionOwner})`);
        return;
    }
    
    const embed = new EmbedBuilder()
        .setColor(0xED4245)
        .setDescription("There are no more tracks");

    try {
        await channel.send({ embeds: [embed] });
    } catch {
        // Channel has no send permission
    }
}

async function sendQueueLoopRestartNotice(client, player, guildData) {
    const sessionOwner = coordinator.resolveSessionOwner(
        player.voiceChannel,
        client.guilds.cache.get(player.guildId)
    );
    if (sessionOwner && sessionOwner !== client.botId) return;

    const channel = resolveAssignedChannel(client, player, guildData);
    if (!channel) return;

    const embed = new EmbedBuilder()
        .setColor(0xed4245)
        .setDescription("There are no more tracks, starting over 🔁");

    try {
        await channel.send({ embeds: [embed] });
    } catch (error) {
        console.error(
            `[euphire] Failed to send queue-loop restart notice in guild ${player.guildId}:`,
            error.message
        );
    }
}

async function editOrSendPlayerMessage(client, guildData, channelId, container, files, voiceChannelId) {
    if (guildData.cannotSendPlayer) return;

    // Check if this bot is the session owner for this voice channel
    if (voiceChannelId) {
        const sessionOwner = coordinator.getSessionOwner(voiceChannelId);
        if (sessionOwner && sessionOwner !== client.botId) {
            // Another bot owns this session, don't send duplicate message
            return;
        }
    }

    const channel = client.channels.cache.get(channelId);
    if (!channel) {
        // Channel no longer exists; clear stale IDs
        guildData.playerMessageId = null;
        guildData.playerChannelId = null;
        return;
    }

    const messageId = guildData.playerMessageId;

    if (messageId) {
        try {
            const msg = await channel.messages.fetch(messageId);
            await msg.edit({
                components: [container],
                files: files,
                flags: MessageFlags.IsComponentsV2,
            });
            return;
        } catch (err) {
            console.log(`[euphire] Failed to edit player message: ${err.message}`);
            if (isMissingPermissions(err)) {
                guildData.cannotSendPlayer = true;
                clearUpdateInterval(guildData);
                return;
            }
            // Message or channel no longer exists — clear stale IDs and send a new one
            console.log(`[euphire] Clearing stale player message ID and sending new message`);
            guildData.playerMessageId = null;
            guildData.playerChannelId = null;
            guildData.updateInterval && clearInterval(guildData.updateInterval);
            guildData.updateInterval = null;
        }
    }

    try {
        const newMsg = await channel.send({
            components: [container],
            files: files,
            flags: MessageFlags.IsComponentsV2,
        });

        guildData.playerMessageId = newMsg.id;
        guildData.playerChannelId = channel.id;

        // Save to MongoDB
        const { saveGuildData } = require('../utils/mongoGuildData');
        await saveGuildData(client.guilds.cache.get(channel.guildId)?.id, guildData);
    } catch (sendErr) {
        if (isMissingPermissions(sendErr)) {
            guildData.cannotSendPlayer = true;
            clearUpdateInterval(guildData);
            return;
        }
        console.error("[euphire] Failed to send player message:", sendErr.message);
    }
}

function canSendToChannel(channel) {
    return Boolean(channel && typeof channel.send === "function");
}

function resolveAssignedChannel(client, player, guildData) {
    const ids = [
        guildData?.announcementChannelId,
        player?.assignedTextChannel,
        player?.textChannel,
        player?.voiceChannel ? coordinator.getSessionChannel(player.voiceChannel) : null,
        player?.playerChannelId,
        guildData?.playerChannelId,
        player?.voiceChannel,
    ].filter(Boolean);

    const seen = new Set();
    for (const id of ids) {
        if (seen.has(id)) continue;
        seen.add(id);
        const channel = client.channels.cache.get(id);
        if (canSendToChannel(channel)) return channel;
    }
    return null;
}

function resolveNowPlayingChannel(client, player, guildData) {
    return resolveAssignedChannel(client, player, guildData);
}

async function sendLastfmLoginPrompt(client, player, guildData, userId) {
    const now = Date.now();
    for (const [id, timestamp] of lastfmLoginPromptCooldowns) {
        if (now - timestamp >= LASTFM_LOGIN_PROMPT_COOLDOWN_MS) {
            lastfmLoginPromptCooldowns.delete(id);
        }
    }
    if (lastfmLoginPromptCooldowns.has(userId)) return;

    const channel = resolveAssignedChannel(client, player, guildData);
    if (!channel) return;

    const embed = new EmbedBuilder()
        .setColor(0xf5a623)
        .setDescription(
            "Want to connect Euphie to fmbot?\n" +
            "Run `e!login` to connect your account and have your music scrobbled automatically."
        );

    try {
        await channel.send({ embeds: [embed] });
        lastfmLoginPromptCooldowns.set(userId, now);
    } catch (error) {
        console.error("[Last.fm] Failed to send login prompt:", error.message);
    }
}

function buildStartedPlayingEmbed(client, player, track, settings) {
    const { title, artist } = getSpotifyTrackDisplayParts(track);
    const escapedTitle = title.replace(/[\[\]]/g, "\\$&").slice(0, 512);
    const escapedArtist = artist
        ? artist.replace(/[\[\]]/g, "\\$&").slice(0, 256)
        : null;
    const displayName = escapedArtist
        ? `**${escapedTitle}** **by** **${escapedArtist}**`
        : `**${escapedTitle}**`;
    const trackUrl = getTrackAnnouncementUrl(track);
    const trackText = trackUrl
        ? `[${displayName}](${trackUrl})`
        : displayName;

    const embed = new EmbedBuilder()
        .setColor(0x4f545c)
        .setDescription(
            `${getTrackSourceEmoji(client, player, track)}${getTrackSourceEmojiSeparator(track)}Started playing ${trackText}`
        );
    if (settings?.textAnnounceExtended) {
        const info = track?.info || {};
        const queuedTrackIndex = Array.isArray(player?.queue)
            ? player.queue.findIndex(
                  (queuedTrack) =>
                      queuedTrack === track ||
                      (queuedTrack?.track &&
                          queuedTrack.track === track?.track) ||
                      (queuedTrack?.info?.identifier &&
                          queuedTrack.info.identifier === info.identifier)
              )
            : -1;
        const isCurrentTrack =
            player?.current === track ||
            (player?.current?.track &&
                player.current.track === track?.track) ||
            (player?.current?.info?.identifier &&
                player.current.info.identifier === info.identifier);
        const queuePosition = isCurrentTrack
            ? 1
            : queuedTrackIndex >= 0
              ? queuedTrackIndex + (player?.current ? 2 : 1)
              : null;
        const artwork =
            info.spotifyArtworkUrl ||
            info.artworkUrl ||
            info.thumbnail ||
            track?.pluginInfo?.artworkUrl;
        if (artwork) embed.setThumbnail(artwork);
        embed.addFields(
            {
                name: "Duration",
                value: fmtDuration(info.length),
                inline: true,
            },
            {
                name: "Requested by",
                value: info.requester?.id
                    ? `<@${info.requester.id}>`
                    : "Unknown",
                inline: true,
            },
            {
                name: "Position in queue",
                value:
                    queuePosition === null
                        ? "Now playing"
                        : String(queuePosition),
                inline: true,
            },
        );
    }
    return embed;
}

function shouldAnnounceTrackStart(player, track) {
    const trackId =
        track?.info?.identifier ||
        track?.info?.uri ||
        track?.track;
    if (!trackId) return true;

    const isRepeatedTrackLoop =
        player.loop === "track" &&
        player._lastAnnouncedTrackId === trackId;
    player._lastAnnouncedTrackId = trackId;
    return !isRepeatedTrackLoop;
}

async function sendNowPlayingPayload(channel, client, player, track, settings) {
    try {
        return await channel.send({
            embeds: [buildStartedPlayingEmbed(client, player, track, settings)],
        });
    } catch (error) {
        console.error("[euphire] Failed to send started-playing embed:", error);
        return null;
    }
}

/**
 * Always post a new now-playing card in the play/skip text channel
 * (or the voice channel chat) so people can see the current track.
 */
async function announceNowPlaying(client, player, track, guildData) {
    // Check if this bot is the session owner for this voice channel
    const sessionOwner = coordinator.getSessionOwner(player.voiceChannel);
    if (sessionOwner && sessionOwner !== client.botId) {
        // Another bot owns this session, don't send duplicate message
        console.log(`[euphire] Skipping now playing - bot ${client.botId} is not the session owner (owner: ${sessionOwner})`);
        return;
    }

    // No musicard generation - removed
    const currentTrack = player.current;
    const announcementTrack =
        currentTrack &&
        (currentTrack.track === track?.track ||
            currentTrack.info?.identifier === track?.info?.identifier)
            ? currentTrack
            : track;
    if (announcementTrack !== track && track?.info?.spotifyTitle) {
        applySpotifyTrackMetadata(announcementTrack, {
            url: track.info.spotifyUrl,
            artworkUrl: track.info.spotifyArtworkUrl,
            title: track.info.spotifyTitle,
            artist: track.info.spotifyArtist,
        });
    }

    const settings = getEffectiveSessionSettings(
        guildData,
        coordinator.getSessionDJ(player.voiceChannel),
        player.voiceChannel
    );
    await updateStageAnnouncement(client, player, announcementTrack, settings);
    const channel = resolveNowPlayingChannel(client, player, guildData);

    if (!settings.textAnnounce || !channel) {
        if (!channel && settings.textAnnounce) {
            console.warn(`[euphire] No channel available to send now playing for guild ${player.guildId}`);
        }
        return;
    }

    const previousAnnouncement =
        settings.textAnnounceAutoDelete &&
        player.announcementMessageId &&
        player.announcementChannelId
            ? {
                  channelId: player.announcementChannelId,
                  messageId: player.announcementMessageId,
              }
            : null;
    const newMsg = await sendNowPlayingPayload(
        channel,
        client,
        player,
        announcementTrack,
        settings
    );
    if (!newMsg) return;

    if (previousAnnouncement) {
        let previousChannel =
            client.channels.cache.get(previousAnnouncement.channelId) || null;
        if (!previousChannel && client.channels.fetch) {
            try {
                previousChannel = await client.channels.fetch(
                    previousAnnouncement.channelId
                );
            } catch (error) {
                console.warn(
                    `[euphire] Could not fetch previous announcement channel ${previousAnnouncement.channelId}:`,
                    error.message
                );
            }
        }
        if (previousChannel?.messages?.fetch) {
            try {
                const previousMessage = await previousChannel.messages.fetch(
                    previousAnnouncement.messageId
                );
                await previousMessage.delete();
            } catch (error) {
                if (error.code !== 10008) {
                    console.warn(
                        `[euphire] Could not delete previous announcement ${previousAnnouncement.messageId}:`,
                        error.message
                    );
                }
            }
        }
    }

    player.announcementMessageId = newMsg.id;
    player.announcementChannelId = channel.id;
    player.assignedTextChannel = channel.id;
    if (player.voiceChannel) {
        coordinator.setSessionChannel(player.voiceChannel, channel.id);
    }
}

async function updateStageAnnouncement(client, player, track, settings) {
    if (!settings.stageAnnounce || !player.voiceChannel) {
        return;
    }
    const channel = client.channels.cache.get(player.voiceChannel);
    if (!channel || channel.type !== ChannelType.GuildStageVoice) return;
    const topic = formatAnnouncementTemplate(
        settings.stageAnnounceTemplate || "${track.title}",
        client,
        player,
        track
    );
    try {
        await channel.edit({ topic: topic.slice(0, 120) });
    } catch (error) {
        console.warn(
            `[euphire] Could not update stage topic for ${channel.id}:`,
            error.message
        );
    }
}

async function updateVoiceStatus(client, player, track, settings) {
    if (
        !settings.voiceStatusAnnounce ||
        !player.voiceChannel ||
        typeof client.rest?.put !== "function"
    ) {
        return;
    }
    const template = track
        ? settings.voiceStatusAnnounceTemplate
        : settings.voiceStatusDefault;
    const status = formatAnnouncementTemplate(
        template || "",
        client,
        player,
        track
    ).slice(0, 500);
    try {
        await client.rest.put(`/channels/${player.voiceChannel}/voice-status`, {
            body: { status },
        });
    } catch (error) {
        console.warn(
            `[euphire] Could not update voice status for ${player.voiceChannel}:`,
            error.message
        );
    }
}

function fmtDuration(milliseconds) {
    const totalSeconds = Math.max(0, Math.floor((Number(milliseconds) || 0) / 1000));
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function formatAnnouncementTemplate(template, client, player, track) {
    const info = track?.info || {};
    const requester =
        info.requester && typeof info.requester === "object"
            ? info.requester
            : {};
    const requesterId =
        requester.id ||
        (typeof info.requester === "string" ? info.requester : "");
    const requesterName =
        requester.globalName ||
        requester.displayName ||
        requester.username ||
        "Unknown";
    const sourceName = info.sourceName || info.source?.name || "Unknown";
    const displayTitle = cleanDisplayTitle(
        info.spotifyTitle || info.displayTitle || info.title
    );
    const displayAuthor = cleanDisplayArtist(
        info.spotifyArtist || info.displayAuthor || info.author
    ).replace(/\s+-\s+Topic$/i, "");
    const values = {
        "track.title": displayTitle || "Unknown track",
        "track.author": displayAuthor || "Unknown artist",
        "track.duration": fmtDuration(info.length),
        "track.source.name": sourceName,
        "track.source.icon.emoji": getTrackSourceEmoji(client, player, track),
        "track.identifier": info.identifier || "Unknown",
        "requester.name": requesterName,
        "requester.tag":
            requester.tag ||
            (requester.username && requester.discriminator
                ? `${requester.username}#${requester.discriminator}`
                : requester.username) ||
            "Unknown",
        "requester.id": requesterId || "Unknown",
    };
    return String(template || "").replace(
        /\$\{(track\.[^}]+|requester\.[^}]+)\}/g,
        (placeholder, key) =>
            Object.prototype.hasOwnProperty.call(values, key)
                ? String(values[key])
                : placeholder
    );
}

/**
 * Refresh the player message with an updated musicard image
 * DISABLED: Since we removed the progress bar, we don't need periodic updates
 */
async function refreshPlayerMessage(client, guildId) {
    // Disabled - no longer needed since we don't have progress bars
    return;
}

/**
 * Start the 15-second auto-update interval for a guild
 */
function startUpdateInterval(client, guildId) {
    // Disabled - no longer needed since we don't have progress bars
    return;
}

/**
 * Set up all riffy player event handlers
 */
function setupPlayerHandler(client) {
    if (!client.riffy) {
        console.warn('[euphire] Riffy client not initialized; player handlers not attached.');
        return;
    }

    client.riffy.on("playerUpdate", (player) => {
        markPlayerPositionUpdated(player);
    });

    // Initialize statistics database
    (async () => {
        try {
            const { cleanupOrphanedSessions } = require("../utils/mongoStats");
            await cleanupOrphanedSessions();
        } catch (err) {
            console.error("[euphire] Failed to initialize statistics database:", err.message);
        }
    })();
    // --- Node Connected ---
    client.riffy.on("nodeConnect", async (node) => {
        console.log(`[euphire] Lavalink node "${node.name}" connected.`);
        client.riffy.readyNodeNames.add(node.name);
        const primaryNodeName = config.node.name || config.node.host;
        let migratedPlayers = 0;
        let migrationFailures = 0;

        const playersToMove = [...client.riffy.players.values()].filter(
            (player) =>
                player.node !== node &&
                (node.name === primaryNodeName ||
                    !client.riffy.readyNodeNames.has(player.node.name))
        );
        const results = await Promise.allSettled(
            playersToMove.map((player) => client.riffy.migrate(player, node))
        );

        for (const result of results) {
            if (result.status === "fulfilled") {
                migratedPlayers += 1;
            } else {
                migrationFailures += 1;
                console.error(
                    `[euphire] Could not move a player to ready Lavalink node "${node.name}":`,
                    result.reason
                );
            }
        }

        await sendLavalinkNodeStatus({
            client,
            node,
            connected: true,
            migratedPlayers,
            migrationFailures,
        });
    });

    // --- Node Error ---
    client.riffy.on("nodeError", (node, error) => {
        client.riffy.readyNodeNames.delete(node.name);
        console.error(`[euphire] Node "${node.name}" error:`, error.message);
        recordIncident("Lavalink", `Node error: ${error.message.substring(0, 50)}`);
        void sendLavalinkNodeStatus({
            client,
            node,
            connected: false,
            error,
        });
    });

    client.riffy.on("nodeDestroy", (node) => {
        client.riffy.readyNodeNames.delete(node.name);
        console.warn(`[euphire] Node "${node.name}" was removed.`);
        void sendLavalinkNodeStatus({
            client,
            node,
            connected: false,
            error: "Riffy removed this node from its active connection map.",
        });
    });

    // --- Node Disconnect ---
    client.riffy.on("nodeDisconnect", (node, details) => {
        client.riffy.readyNodeNames.delete(node.name);
        console.warn(`[euphire] Node "${node.name}" disconnected.`);
        recordIncident("Lavalink", "Node disconnected");
        void sendLavalinkNodeStatus({
            client,
            node,
            connected: false,
            error: details?.reason || details?.event || null,
        });
    });

    // --- Node Reconnected (Riffy built-in auto-reconnect) ---
    client.riffy.on("nodeReconnect", (node) => {
        console.log(`[euphire] Node "${node.name}" reconnected successfully.`);
    });

    // --- Track Start ---
    client.riffy.on("trackStart", async (player, track) => {
        try {
            // Check if this bot is the session owner for this voice channel
            const sessionOwner = coordinator.getSessionOwner(player.voiceChannel);
            if (sessionOwner && sessionOwner !== client.botId) {
                // Another bot owns this session, don't handle duplicate events
                console.log(`[euphire] Skipping trackStart - bot ${client.botId} is not the session owner (owner: ${sessionOwner})`);
                return;
            }

            markPlayerTrackStarted(player, track);
            if (player._euphirePriorityTrack === track) {
                delete player._euphirePriorityTrack;
            }

            if (player._commandPlaybackEndTimer) {
                clearInterval(player._commandPlaybackEndTimer);
                player._commandPlaybackEndTimer = null;
            }
            markPlayerPositionUpdated(player, 0);

            // Check if the voice channel still exists
            const channel = client.channels.cache.get(player.voiceChannel);
            if (!channel) {
                console.log(`[euphire] Voice channel ${player.voiceChannel} no longer exists, releasing bot ${client.botId}`);
                await coordinator.releaseBot(player.voiceChannel, client.botId);
                player.destroy();
                return;
            }

            const playbackOptions = track.info?.playbackOptions;
            const startMs = Number(playbackOptions?.startMs) || 0;
            if (startMs > 0) {
                await player.seek(startMs);
                markPlayerPositionUpdated(player, startMs);
            }
            setTrackPlaybackEndTimer(player, track);

            const guildData = getGuildData(player.guildId);
            const voiceStatusSettings = getEffectiveSessionSettings(
                guildData,
                coordinator.getSessionDJ(player.voiceChannel),
                player.voiceChannel
            );
            updateVoiceStatus(
                client,
                player,
                track,
                voiceStatusSettings
            ).catch((err) => {
                console.warn(
                    `[euphire] updateVoiceStatus failed for ${player.guildId}:`,
                    err?.message || err
                );
            });

            try {
                if (!track?.info?.spotifyTitle) {
                    const requester =
                        track?.info?.requester ||
                        (player.requesterId ? { id: player.requesterId } : null);
                    const spotifyMetadata = await findSpotifyTrackMetadata(
                        client.riffy,
                        track,
                        requester
                    );
                    applySpotifyTrackMetadata(track, spotifyMetadata);
                }
            } catch (err) {
                console.error(
                    `[euphire] [${client.botId}] Spotify metadata lookup failed:`,
                    err?.message || err
                );
            }

            try {
                const { recordPlayedTrackKeys } = require("../utils/autoplay");
                recordPlayedTrackKeys(guildData, track);
                saveGuildData(player.guildId, guildData).catch(() => {});
            } catch {}

            startPlayerTracking(client, player);

            // Start voice channel monitoring
            startVoiceChannelMonitoring(client, player.guildId);

            if (shouldAnnounceTrackStart(player, track)) {
                announceNowPlaying(client, player, track, guildData).catch(
                    (err) => {
                        console.error(
                            "[euphire] announceNowPlaying failed:",
                            err?.message || err
                        );
                    }
                );
            }

            await require("../utils/playbackRecovery")
                .saveRecentlyPlayedTrack(track)
                .catch((err) => {
                    console.error(
                        `[euphire] Failed to save recently played track for guild ${player.guildId}:`,
                        err.message
                    );
                });
            await require("../utils/playbackRecovery")
                .persistPlayer(client, player)
                .catch((err) => {
                    console.error(
                        `[euphire] Failed to persist playback session for ${player.guildId}:`,
                        err.message
                    );
                });
            guildData.cannotSendPlayer = false;
            player.skipVotes = new Set();
            clearPlayerIdleTimeout(player, guildData, true);
            clearPlayerPauseTimeout(player);

            // Fallback: if previous track session was still open (e.g. trackEnd didn't fire), commit it naturally now!
            if (player.currentSessionId) {
                console.log(`[euphire] [${client.botId}] trackStart: ending previous track session ${player.currentSessionId} (completed naturally)`);
                try {
                    await endSession(player.currentSessionId, true);
                } catch (err) {
                    console.error("[euphire] Error ending previous session in trackStart:", err.message);
                }
                player.currentSessionId = null;
            }

            // Save the previous track for the "Previous" button
            if (player.previous) {
                if (!Array.isArray(guildData.previousTracks)) {
                    guildData.previousTracks = [];
                }
                guildData.previousTracks.push(player.previous);
                // Keep history limited to 20 tracks to prevent memory bloat
                if (guildData.previousTracks.length > 20) {
                    guildData.previousTracks.shift();
                }
            }

            // Last.fm scrobbling: update now playing for all users in VC (including temp VCs and requester)
            try {
                let voiceChannel = client.channels.cache.get(player.voiceChannel);
                if (!voiceChannel && player.voiceChannel) {
                    voiceChannel = await client.channels.fetch(player.voiceChannel).catch(() => null);
                }

                const trackInfo = track.info || {};
                let artist = trackInfo.author || "Unknown";
                let trackName = trackInfo.title || "Unknown";
                if ((artist === "Unknown" || artist.includes("- Topic")) && trackName.includes(" - ")) {
                    const parts = trackName.split(" - ");
                    if (parts.length >= 2) {
                        artist = parts[0].trim();
                        trackName = parts.slice(1).join(" - ").trim();
                    }
                }
                const album = trackInfo.album || null;
                const duration = trackInfo.length || 0;

                // Collect all listeners in VC (temp VC safe) plus requester
                const targetUserIds = new Set();
                if (voiceChannel?.members) {
                    for (const [mId, m] of voiceChannel.members) {
                        if (!m.user?.bot) targetUserIds.add(mId);
                    }
                }
                if (voiceChannel?.guild?.voiceStates?.cache) {
                    for (const [vId, vs] of voiceChannel.guild.voiceStates.cache) {
                        if (vs.channelId === player.voiceChannel) {
                            const member = vs.member || voiceChannel.guild.members.cache.get(vId);
                            if (!member?.user?.bot) targetUserIds.add(vId);
                        }
                    }
                }
                const reqId = track?.info?.requester?.id || (typeof track?.info?.requester === 'string' ? track?.info?.requester : null) || player.requesterId;
                if (reqId) targetUserIds.add(reqId);

                for (const memberId of targetUserIds) {
                    const userData = await getUserData(memberId);
                    if (userData.lastfmSessionKey) {
                        // Update now playing
                        await updateNowPlaying(
                            userData.lastfmSessionKey,
                            artist,
                            trackName,
                            album,
                            duration
                        );
                        console.log(`[Last.fm] Updated now playing for ${userData.lastfmUsername}: ${trackName} by ${artist}`);

                        // Set up scrobble timer (50% of duration or 4 minutes, whichever comes first)
                        const scrobbleDelay = Math.min(
                            duration * 0.5,
                            4 * 60 * 1000 // 4 minutes
                        );

                        // Clear existing timer for this user
                        if (scrobbleTimers.has(memberId)) {
                            clearTimeout(scrobbleTimers.get(memberId));
                        }

                        // Set new scrobble timer
                        const timer = setTimeout(async () => {
                            try {
                                await scrobble(
                                    userData.lastfmSessionKey,
                                    artist,
                                    trackName,
                                    album,
                                    Date.now(),
                                    duration
                                );
                                console.log(`[Last.fm] Scrobbled for ${userData.lastfmUsername}: ${trackName}`);
                            } catch (err) {
                                console.error(`[Last.fm] Scrobble failed for ${userData.lastfmUsername}:`, err.message);
                            }
                        }, scrobbleDelay);

                        scrobbleTimers.set(memberId, timer);
                    } else if (String(memberId) === String(reqId)) {
                        await sendLastfmLoginPrompt(
                            client,
                            player,
                            guildData,
                            String(memberId)
                        );
                    }
                }
            } catch (err) {
                console.error("[Last.fm] Failed to update now playing:", err.message);
            }

            // Clear queue end time since a new track started
            guildData.queueEndTime = null;

            // Start statistics tracking session
            try {
                const requester = track.info.requester;
                const userId = requester?.id || (typeof requester === "string" ? requester : null);
                if (userId) {
                    const sessionId = await startSession(player.guildId, userId, track, client, player.voiceChannel);
                    player.currentSessionId = sessionId;
                    player.sessionStartedAt = Date.now();
                    player.sessionUserId = userId;
                    console.log(`[euphire] [${client.botId}] Started stats session:`, sessionId, "for user:", userId, "track:", track.info.title, "duration:", track.info.length);

                    // Add current voice channel members as participants
                    const voiceChannel = client.channels.cache.get(player.voiceChannel);
                    if (voiceChannel) {
                        const participantIds = new Set();
                        if (voiceChannel.members) {
                            voiceChannel.members.forEach((member) => {
                                if (!member.user?.bot) {
                                    participantIds.add(member.id);
                                }
                            });
                        }
                        const guild = client.guilds.cache.get(player.guildId);
                        if (guild?.voiceStates?.cache) {
                            guild.voiceStates.cache.forEach((vs, memberId) => {
                                if (vs.channelId === player.voiceChannel && memberId !== client.user?.id) {
                                    const m = vs.member || guild.members.cache.get(memberId);
                                    if (!m?.user?.bot) {
                                        participantIds.add(memberId);
                                    }
                                }
                            });
                        }
                        await Promise.all(
                            [...participantIds].map((pId) =>
                                addSessionParticipant(sessionId, pId)
                            )
                        );
                    }
                } else {
                    console.log(`[euphire] [${client.botId}] No requester found for track, not starting stats session`);
                }
            } catch (err) {
                console.error("[euphire] Failed to start stats session:", err.message);
                console.error("[euphire] Stack:", err.stack);
            }

            // Auto-update interval disabled (no progress bars)
        } catch (error) {
            console.error("[euphire] trackStart error:", error);
        }
    });

    // --- Track End (natural completion) ---
    // NOTE: Riffy doesn't reliably emit trackEnd, so we use trackStart fallback and queueEnd instead
    client.riffy.on("trackEnd", async (player, track, payload) => {
        try {
            if (player._euphirePriorityTrack === track) {
                delete player._euphirePriorityTrack;
            }
            markPlayerTrackEnded(player, track);

            if (player._commandPlaybackEndTimer) {
                clearInterval(player._commandPlaybackEndTimer);
                player._commandPlaybackEndTimer = null;
            }
            const guildData = getGuildData(player.guildId);
            const queueLoopUpdate = handleQueueLoopTrackEnd(
                player,
                track,
                payload
            );
            const queueRestarting = queueLoopUpdate.restarted;
            await stopPlayerTracking(player, true);

            console.log("[euphire] trackEnd event fired for track:", track?.info?.title);
            let queueUpdated = queueLoopUpdate.updated;
            const playbackOptions = track?.info?.playbackOptions;
            const completedNaturally =
                String(payload?.reason || "").toLowerCase() === "finished" ||
                playbackOptions?.rangeEnded;
            if (completedNaturally && playbackOptions?.removeFromCollection) {
                const {
                    collectionId,
                    userId,
                    trackKey,
                } = playbackOptions.removeFromCollection;
                await require("../commands/collection").removePlayedCollectionTrack(
                    userId,
                    collectionId,
                    trackKey
                );
            }
            if (
                (guildData.removeAfterPlayed ||
                    playbackOptions?.removeAfterPlayed) &&
                player.loop !== "queue" &&
                completedNaturally &&
                track?.info?.uri
            ) {
                const repeatedIndex = Array.from(player.queue || []).findIndex(
                    (queuedTrack) => queuedTrack.info?.uri === track.info.uri
                );
                if (repeatedIndex !== -1) {
                    player.queue.splice(repeatedIndex, 1);
                    queueUpdated = true;
                }
            }
            if (guildData.shuffleRepeat && player.loop === "queue" && player.queue?.length > 1) {
                player.queue.shuffle();
                queueUpdated = true;
            }
            if (guildData.selectRandom && player.queue?.length > 1) {
                const randomIndex = Math.floor(
                    Math.random() * player.queue.length
                );
                if (randomIndex > 0) {
                    const [selectedTrack] = player.queue.splice(randomIndex, 1);
                    player.queue.unshift(selectedTrack);
                    queueUpdated = true;
                }
            }
            if (queueUpdated) {
                await require("../utils/playbackRecovery").persistPlayer(client, player);
            }
            if (queueRestarting) {
                await sendQueueLoopRestartNotice(client, player, guildData);
            }

            // Last.fm scrobbling: scrobble for all users in VC
            try {
                let voiceChannel = client.channels.cache.get(player.voiceChannel);
                if (!voiceChannel && player.voiceChannel) {
                    voiceChannel = await client.channels.fetch(player.voiceChannel).catch(() => null);
                }

                if (track) {
                    const trackInfo = track.info || {};
                    let artist = trackInfo.author || "Unknown";
                    let trackName = trackInfo.title || "Unknown";
                    if ((artist === "Unknown" || artist.includes("- Topic")) && trackName.includes(" - ")) {
                        const parts = trackName.split(" - ");
                        if (parts.length >= 2) {
                            artist = parts[0].trim();
                            trackName = parts.slice(1).join(" - ").trim();
                        }
                    }
                    const album = trackInfo.album || null;
                    const duration = trackInfo.length || 0;

                    const targetUserIds = new Set();
                    if (voiceChannel?.members) {
                        for (const [mId, m] of voiceChannel.members) {
                            if (!m.user?.bot) targetUserIds.add(mId);
                        }
                    }
                    if (voiceChannel?.guild?.voiceStates?.cache) {
                        for (const [vId, vs] of voiceChannel.guild.voiceStates.cache) {
                            if (vs.channelId === player.voiceChannel) {
                                const member = vs.member || voiceChannel.guild.members.cache.get(vId);
                                if (!member?.user?.bot) targetUserIds.add(vId);
                            }
                        }
                    }
                    const reqId = track?.info?.requester?.id || (typeof track?.info?.requester === 'string' ? track?.info?.requester : null) || player.requesterId;
                    if (reqId) targetUserIds.add(reqId);

                    for (const memberId of targetUserIds) {
                        const userData = await getUserData(memberId);
                        if (userData.lastfmSessionKey) {
                            // Clear pending scrobble timer
                            if (scrobbleTimers.has(memberId)) {
                                clearTimeout(scrobbleTimers.get(memberId));
                                scrobbleTimers.delete(memberId);
                            }

                            // Scrobble immediately on track end
                            await scrobble(
                                userData.lastfmSessionKey,
                                artist,
                                trackName,
                                album,
                                Date.now(),
                                duration
                            );
                            console.log(`[Last.fm] Scrobbled on track end for ${userData.lastfmUsername}: ${trackName}`);
                        }
                    }
                }
            } catch (err) {
                console.error("[Last.fm] Failed to scrobble on track end:", err.message);
            }

            // Only completed tracks should count as natural completions.
            try {
                const sessionIdToEnd = player.currentSessionId;
                if (sessionIdToEnd) {
                    player.currentSessionId = null;
                    const completedNaturally =
                        String(payload?.reason || "").toLowerCase() === "finished";
                    console.log(
                        `[euphire] [${client.botId}] trackEnd: ending session (${completedNaturally ? "natural completion" : payload?.reason || "early end"}), sessionId:`,
                        sessionIdToEnd
                    );
                    await endSession(
                        sessionIdToEnd,
                        completedNaturally,
                        completedNaturally ? null : player.position
                    );
                }
            } catch (err) {
                console.error("[euphire] Failed to end stats session on track end:", err.message);
            }
        } catch (error) {
            console.error("[euphire] trackEnd error:", error);
        }
    });

    // --- Queue End ---
    client.riffy.on("queueEnd", async (player) => {
        try {
            if (player._stoppingPlayer) return;
            if (player._restoringSession || player._pendingResumeSnapshot) {
                console.log(
                    `[euphire] Ignoring queueEnd while restoring saved session for guild ${player.guildId}`
                );
                return;
            }

            // Check if this bot is the session owner for this voice channel
            const sessionOwner = coordinator.getSessionOwner(player.voiceChannel);
            if (sessionOwner && sessionOwner !== client.botId) {
                // Another bot owns this session, don't handle duplicate events
                console.log(`[euphire] Skipping queueEnd - bot ${client.botId} is not the session owner (owner: ${sessionOwner})`);
                return;
            }

            markPlayerIdle(player);

            // Check if the voice channel still exists
            const channel = client.channels.cache.get(player.voiceChannel);
            if (!channel) {
                console.log(`[euphire] Voice channel ${player.voiceChannel} no longer exists, releasing bot ${client.botId}`);
                await coordinator.releaseBot(player.voiceChannel, client.botId);
                player.destroy();
                return;
            }

            const guildData = getGuildData(player.guildId);
            const queueWasCleared = player._clearQueueRequested === true;
            if (queueWasCleared) {
                clearTimeout(player._clearQueueRestoreTimer);
                player._clearQueueRequested = false;
                player.setLoop(player._clearQueueLoopMode || "none");
                delete player._clearQueueLoopMode;
                delete player._clearQueueRestoreTimer;
            }
            await stopPlayerTracking(player, true);

            // Last.fm scrobbling: clear all pending scrobble timers for this session
            try {
                const voiceChannel = client.channels.cache.get(player.voiceChannel);
                if (voiceChannel) {
                    const members = voiceChannel.members.filter(m => !m.user.bot);
                    for (const [memberId, member] of members) {
                        if (scrobbleTimers.has(memberId)) {
                            clearTimeout(scrobbleTimers.get(memberId));
                            scrobbleTimers.delete(memberId);
                        }
                    }
                }
            } catch (err) {
                console.error("[Last.fm] Failed to clear scrobble timers:", err.message);
            }

            // End statistics tracking session (natural completion)
            try {
                const sessionIdToEnd = player.currentSessionId;
                if (sessionIdToEnd) {
                    console.log(`[euphire] [${client.botId}] queueEnd: ending session (natural completion), sessionId:`, sessionIdToEnd);
                    await endSession(sessionIdToEnd, true);
                    player.currentSessionId = null;
                    console.log("[euphire] queueEnd: session ended successfully");
                }
            } catch (err) {
                console.error("[euphire] Failed to end stats session:", err.message);
                console.error("[euphire] Stack:", err.stack);
            }

            // Stop the auto-update interval
            if (!hasOtherActivePlayer(client, player.guildId)) {
                clearUpdateInterval(guildData);
            }

            // Stop voice channel monitoring
            stopVoiceChannelMonitoring(player.guildId, client.botId);

            await updateVoiceStatus(
                client,
                player,
                null,
                getEffectiveSessionSettings(
                    guildData,
                    coordinator.getSessionDJ(player.voiceChannel),
                    player.voiceChannel
                )
            );

            // Resolve the specific channel assigned to this bot and its DJ
            const assignedChannel = resolveAssignedChannel(client, player, guildData);

            if (player.leaveAfterQueueEnd) {
                player.leaveAfterQueueEnd = false;
                await require("../utils/playbackRecovery")
                    .removeSavedSession(player.guildId, client.botId)
                    .catch((err) => {
                        console.error(
                            `[euphire] Failed to clear playback snapshot after playleave for ${player.guildId}:`,
                            err.message
                        );
                    });
                stopVoiceChannelMonitoring(player.guildId, client.botId);
                await coordinator.releaseBot(player.voiceChannel, client.botId);
                markIntentionalDisconnect(player);
                player._stoppingPlayer = true;
                try {
                    await player.destroy();
                } finally {
                    delete player._stoppingPlayer;
                }
                return;
            }

            // Autoplay is scoped to this player session.
            if (!queueWasCleared && player.autoplayEnabled) {
                const { handleAutoplay } = require("../utils/autoplay");
                const autoplayStarted = await handleAutoplay(client, player, guildData);
                if (autoplayStarted) {
                    console.log(`[euphire] Autoplay successfully queued and started next track in guild ${player.guildId}`);
                    return;
                }
            }

            // Set 3-minute idle timeout before leaving
            const { setPlayerIdleTimeout } = require("../utils/playback");
            await require("../utils/playbackRecovery")
                .removeSavedSession(player.guildId, client.botId)
                .catch((err) => {
                    console.error(
                        `[euphire] Failed to clear completed playback session for ${player.guildId}:`,
                        err.message
                    );
                });
            setPlayerIdleTimeout(client, player, guildData, "idle");

            // Keep the started-playing announcement in channel history.
            player.announcementMessageId = null;
            player.announcementChannelId = null;

            if (assignedChannel) {
                await sendQueueEmptyNotice(
                    assignedChannel,
                    player.guildId,
                    player.voiceChannel,
                    client,
                    guildData
                );
            }

            if (!hasOtherActivePlayer(client, player.guildId)) {
                guildData.suggestions = [];
            }
        } catch (error) {
            console.error("[euphire] queueEnd error:", error);
        }
    });

    // --- Player Disconnect ---
    client.riffy.on("playerDisconnect", async (player) => {
        const guildData = getGuildData(player.guildId);
        await stopPlayerTracking(player, true);
        if (guildData.recreatingPlayer) return;

        console.log(`[euphire] playerDisconnect fired for bot ${client.botId} in guild ${player.guildId}`);

        // End this player's statistics session without touching another bot's session.
        try {
            if (player.currentSessionId) {
                try {
                    await updateSessionProgress(
                        player.currentSessionId,
                        player.position || 0
                    );
                } catch (err) {
                    console.error(
                        "[euphire] Failed to update final playback progress:",
                        err.message
                    );
                }
                await endSession(player.currentSessionId);
                player.currentSessionId = null;
            }
        } catch (err) {
            console.error("[euphire] Failed to end stats session on disconnect:", err.message);
        }

        // Release only after finalizing track stats so the session aggregate can be saved.
        if (player.voiceChannel) {
            await coordinator.releaseBot(player.voiceChannel, client.botId);
        }

        stopVoiceChannelMonitoring(player.guildId, client.botId);
        
        // Keep started-playing announcements in channel history.
        player.announcementMessageId = null;
        player.announcementChannelId = null;
        if (player.idleTimeout) {
            clearTimeout(player.idleTimeout);
            player.idleTimeout = null;
        }
        
        if (!hasOtherActivePlayer(client, player.guildId)) {
            clearUpdateInterval(guildData);
        }
    });

    // --- Track Error / Stuck ---
    client.riffy.on("trackError", async (player, track, payload) => {
        console.error(
            `[euphire] Track error in ${player.guildId} for "${track?.info?.title || "Unknown track"}":`,
            payload?.exception || payload?.error || payload
        );
        stopPlayerTracking(player);
        const guildData = getGuildData(player.guildId);
        
        // End statistics session (error - not natural completion)
        const sessionIdToEnd = player.currentSessionId;
        player.currentSessionId = null;
        if (sessionIdToEnd) {
            try {
                console.log("[euphire] trackError: ending session (error)");
                await endSession(sessionIdToEnd, false, player.position);
            } catch (err) {
                console.error("[euphire] Failed to end stats session on track error:", err.message);
            }
        }
        
        const assignedChannel = resolveAssignedChannel(client, player, guildData);
        if (assignedChannel) {
            queueTrackErrorNotice(assignedChannel, player.guildId, track);
        }
    });

    client.riffy.on("trackStuck", async (player, track, payload) => {
        console.warn(`[euphire] Track stuck in ${player.guildId} for "${track.info.title}" (${payload.thresholdMs}ms)`);
        stopPlayerTracking(player);
        
        // End statistics session (stuck - not natural completion)
        try {
            if (player.currentSessionId) {
                console.log("[euphire] trackStuck: ending session (stuck)");
                await endSession(player.currentSessionId, false);
                player.currentSessionId = null;
            }
        } catch (err) {
            console.error("[euphire] Failed to end stats session on track stuck:", err.message);
        }
        
        const assignedChannel = resolveAssignedChannel(
            client,
            player,
            getGuildData(player.guildId)
        );
        if (assignedChannel) {
            const embed = createCouldNotPlayEmbed(track);
            assignedChannel.send({ embeds: [embed] }).catch((error) => {
                console.error("[euphire] Failed to send track status:", error.message);
            });
        }
    });
}

/**
 * Start monitoring voice-channel occupancy for automatic disconnects.
 */
function startVoiceChannelMonitoring(client, guildId) {
    const player = client.riffy?.players?.get(guildId);
    if (!player?.voiceChannel) return;

    const monitorKey = `${client.botId}:${guildId}`;
    if (voiceChannelMonitoringIntervals.has(monitorKey)) return;

    checkVoiceChannelState(client, guildId);
    const interval = setInterval(() => {
        try {
            checkVoiceChannelState(client, guildId);
        } catch (error) {
            console.error(
                `[euphire] Voice-channel monitor failed for ${guildId}:`,
                error.message
            );
        }
    }, VOICE_CHANNEL_MONITOR_INTERVAL_MS);
    interval.unref?.();
    voiceChannelMonitoringIntervals.set(monitorKey, {
        botId: client.botId,
        guildId,
        interval,
    });
}

/**
 * Keep the empty-channel leave timer active during playback.
 */
function checkVoiceChannelState(client, guildId) {
    const player = client.riffy?.players?.get(guildId);
    if (!player?.voiceChannel) {
        stopVoiceChannelMonitoring(guildId, client.botId);
        return;
    }
    const guild = client.guilds.cache.get(guildId);
    if (!guild) return;

    const voiceChannel =
        guild.channels.cache.get(player.voiceChannel) ||
        { id: player.voiceChannel };
    const humans = getHumanVoiceMembers(guild, voiceChannel);
    const guildData = getGuildData(guildId);

    if (humans.length === 0) {
        setPlayerIdleTimeout(client, player, guildData, "empty");
        return;
    }

    if (player._idleTimeoutReason === "empty") {
        clearPlayerIdleTimeout(player, guildData);
        if (
            !player.playing &&
            !player.paused &&
            !(player.queue && player.queue.length > 0)
        ) {
            setPlayerIdleTimeout(client, player, guildData, "idle");
        }
    }
}

/**
 * Stop voice channel monitoring
 */
function stopVoiceChannelMonitoring(guildId, botId) {
    for (const [monitorKey, monitor] of voiceChannelMonitoringIntervals) {
        if (
            monitor.guildId !== guildId ||
            (botId && monitor.botId !== botId)
        ) continue;
        clearInterval(monitor.interval);
        voiceChannelMonitoringIntervals.delete(monitorKey);
    }
}

function hasOtherActivePlayer(client, guildId) {
    return coordinator.getAllClients().some((otherClient) => {
        if (otherClient === client) return false;
        const otherPlayer = otherClient.riffy?.players?.get(guildId);
        return Boolean(otherPlayer?.voiceChannel);
    });
}

module.exports = {
    setupPlayerHandler,
    startVoiceChannelMonitoring,
    stopVoiceChannelMonitoring,
    shouldAnnounceTrackStart,
    updateVoiceStatus,
};
