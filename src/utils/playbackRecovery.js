const { EmbedBuilder, PermissionFlagsBits } = require("discord.js");
const { Track } = require("riffy/build/structures/Track");
const config = require("../../config");
const { getDB } = require("./database");
const {
    waitForNode,
    clearPlayerPauseTimeout,
    markPlayerPositionUpdated,
} = require("./playback");
const coordinator = require("./mongoCoordinator");
const { getGuildData } = require("./mongoGuildData");

const PERSIST_DEBOUNCE_MS = 300;
const CHECKPOINT_INTERVAL_MS = 10000;
const RESUME_TIMEOUT_MS = 3 * 60 * 1000;
const cancelledResumeSnapshots = new Set();

function getResumeSnapshotKey(snapshot) {
    return `${snapshot.guildId}:${snapshot.botId}`;
}

function isResumeSnapshotCancelled(snapshot) {
    return cancelledResumeSnapshots.has(getResumeSnapshotKey(snapshot));
}

function clearResumeTimeout(player) {
    if (!player?._resumeTimeout) return;
    clearTimeout(player._resumeTimeout);
    player._resumeTimeout = null;
}

function cancelPendingResume(player) {
    if (
        !player?._resumeTimeout &&
        !player?._pendingResumeSnapshot &&
        !player?._restoringSession
    ) {
        return false;
    }

    player._cancelPendingResume = true;
    clearResumeTimeout(player);
    clearTimeout(player._sessionPersistTimeout);
    player._sessionPersistTimeout = null;
    delete player._pendingResumeSnapshot;
    player._restoringSession = false;
    return true;
}

async function cancelPendingResumePlayer(client, player, snapshot) {
    if (player._resumeCancellationInProgress) {
        return { alreadyCancelling: true, errors: [] };
    }

    player._resumeCancellationInProgress = true;
    cancelPendingResume(player);
    player._cancelPendingResume = true;
    player._stoppingPlayer = true;

    const errors = [];
    try {
        try {
            player.queue?.clear?.();
        } catch (error) {
            errors.push(`Could not clear the restored queue: ${error.message}`);
        }
        try {
            player.stop?.();
        } catch (error) {
            errors.push(`Could not stop the restored player: ${error.message}`);
        }

        require("./playback").markIntentionalDisconnect(player);
        try {
            await player.destroy();
        } catch (error) {
            errors.push(`Could not disconnect the restored player: ${error.message}`);
        }

        const voiceChannelId =
            snapshot?.voiceChannelId || player.voiceChannel;
        if (voiceChannelId) {
            try {
                await coordinator.releaseBot(voiceChannelId, client.botId);
            } catch (error) {
                errors.push(`Could not release voice channel ${voiceChannelId}: ${error.message}`);
            }
        }

        return { alreadyCancelling: false, errors };
    } finally {
        delete player._stoppingPlayer;
        delete player._resumeCancellationInProgress;
    }
}

async function sendResumeExpiredNotice(client, snapshot) {
    const guild = client.guilds.cache.get(snapshot.guildId);
    if (!guild) {
        console.warn(
            `[euphire] Could not notify guild ${snapshot.guildId} that the resume window expired: guild is unavailable`
        );
        return;
    }

    let channel = snapshot.textChannelId
        ? guild.channels.cache.get(snapshot.textChannelId)
        : null;
    if (!channel && snapshot.textChannelId) {
        try {
            channel = await guild.channels.fetch(snapshot.textChannelId);
        } catch (error) {
            console.warn(
                `[euphire] Could not fetch the resume text channel for guild ${snapshot.guildId}:`,
                error.message
            );
        }
    }
    if (!channel?.send) channel = guild.systemChannel;
    if (!channel?.send) {
        console.warn(
            `[euphire] Could not notify guild ${snapshot.guildId} that the resume window expired: no sendable channel`
        );
        return;
    }

    const embed = new EmbedBuilder()
        .setColor(0xed4245)
        .setTitle("Resume window expired")
        .setDescription(
            "The 3-minute window to run `e!resumesession` has expired. " +
                "I’m leaving this voice channel. Use `e!play` to start another session."
        );

    try {
        await channel.send({ embeds: [embed] });
    } catch (error) {
        console.error(
            `[euphire] Could not send the expired resume notice in channel ${channel.id}:`,
            error.message
        );
    }
}

function scheduleResumeTimeout(client, player, snapshot) {
    clearResumeTimeout(player);

    const timeout = setTimeout(async () => {
        if (player._resumeTimeout !== timeout) return;
        player._resumeTimeout = null;
        if (
            player._cancelPendingResume ||
            client.riffy?.players?.get(snapshot.guildId) !== player
        ) {
            return;
        }

        const pendingSnapshot = player._pendingResumeSnapshot;
        if (!pendingSnapshot) return;

        console.log(
            `[euphire] Resume window expired for guild ${snapshot.guildId}; releasing bot ${client.botId}`
        );

        try {
            await removeSavedSession(
                snapshot.guildId,
                snapshot.botId || client.botId
            );
        } catch (error) {
            console.error(
                `[euphire] Could not delete expired playback session for guild ${snapshot.guildId}:`,
                error.message
            );
        }
        if (
            player._cancelPendingResume ||
            player._pendingResumeSnapshot !== pendingSnapshot ||
            client.riffy?.players?.get(snapshot.guildId) !== player
        ) {
            return;
        }

        await sendResumeExpiredNotice(client, pendingSnapshot);
        if (
            player._cancelPendingResume ||
            player._pendingResumeSnapshot !== pendingSnapshot ||
            client.riffy?.players?.get(snapshot.guildId) !== player
        ) {
            return;
        }

        const voiceChannelId =
            pendingSnapshot.voiceChannelId || player.voiceChannel;
        const { markIntentionalDisconnect } = require("./playback");
        player._stoppingPlayer = true;
        markIntentionalDisconnect(player);
        try {
            await player.destroy();
        } catch (error) {
            console.warn(
                `[euphire] Could not destroy expired resume player for guild ${snapshot.guildId}:`,
                error.message
            );
        }
        const currentPlayer = client.riffy?.players?.get(snapshot.guildId);
        if (currentPlayer && currentPlayer !== player) {
            delete player._stoppingPlayer;
            delete player._pendingResumeSnapshot;
            return;
        }
        if (voiceChannelId) {
            try {
                await coordinator.releaseBot(voiceChannelId, client.botId);
            } catch (error) {
                console.error(
                    `[euphire] Could not release expired voice session ${voiceChannelId}:`,
                    error.message
                );
            }
        }

        delete player._stoppingPlayer;
        delete player._pendingResumeSnapshot;
    }, RESUME_TIMEOUT_MS);

    player._resumeTimeout = timeout;
    player._cancelPendingResume = false;
    timeout.unref?.();
}

function getRequesterId(track) {
    const requester = track?.info?.requester;
    return requester?.id || (typeof requester === "string" ? requester : null);
}

function getRequesterName(track) {
    const requester = track?.info?.requester;
    return requester?.username || requester?.user?.username || null;
}

function normalizeLoopMode(mode) {
    return mode === "track" || mode === "queue" ? mode : "none";
}

function serializeTrack(track, includeEncoded = true) {
    const info = track?.info;
    if (!info || (!info.uri && !track?.track)) return null;

    return {
        ...(includeEncoded && track.track ? { encoded: track.track } : {}),
        uri: info.uri || null,
        identifier: info.identifier || null,
        title: info.title || "Unknown",
        author: info.author || "Unknown Artist",
        length: Number(info.length) || 0,
        sourceName: info.sourceName || null,
        isSeekable: Boolean(info.seekable),
        isStream: Boolean(info.stream),
        isrc: info.isrc || null,
        spotifyTitle: info.spotifyTitle || null,
        spotifyArtist: info.spotifyArtist || null,
        spotifyUrl: info.spotifyUrl || null,
        spotifyArtworkUrl: info.spotifyArtworkUrl || null,
        spotifyTrimEndMs: Number(info.spotifyTrimEndMs) || null,
        displayTitle: info.displayTitle || null,
        displayAuthor: info.displayAuthor || null,
        playbackOptions: info.playbackOptions
            ? {
                  startMs: Number(info.playbackOptions.startMs) || 0,
                  endMs: Number(info.playbackOptions.endMs) || 0,
                  removeAfterPlayed: Boolean(
                      info.playbackOptions.removeAfterPlayed
                  ),
                  removeFromCollection:
                      info.playbackOptions.removeFromCollection
                          ? {
                                collectionId:
                                    info.playbackOptions.removeFromCollection.collectionId,
                                userId:
                                    info.playbackOptions.removeFromCollection.userId,
                                trackKey:
                                    info.playbackOptions.removeFromCollection.trackKey,
                            }
                          : null,
              }
            : null,
        requesterId: getRequesterId(track),
        requesterName: getRequesterName(track),
    };
}

async function removeSavedSession(guildId, botId) {
    if (!guildId || !botId) {
        throw new Error("Both guildId and botId are required to remove a playback session.");
    }
    await getDB()
        .collection("playbackSessions")
        .deleteOne({ guildId, botId });
}

async function saveRecentlyPlayedTrack(track) {
    const requesterId = getRequesterId(track);
    const savedTrack = serializeTrack(track, false);
    if (!requesterId || !savedTrack) return;

    await getDB().collection("recentTracks").updateOne(
        { userId: requesterId },
        {
            $set: { userId: requesterId, updatedAt: Date.now() },
            $push: { tracks: savedTrack },
        },
        { upsert: true }
    );
}

async function writePlayerSnapshot(client, player) {
    const queue = Array.from(player.queue || [])
        .map((track) => serializeTrack(track))
        .filter(Boolean);
    const loopQueueRepeat = Array.from(player._queueLoopRepeatTracks || [])
        .map((track) => serializeTrack(track))
        .filter(Boolean);
    const current =
        player.playing || player.paused ? serializeTrack(player.current) : null;

    if (!current && queue.length === 0 && loopQueueRepeat.length === 0) {
        cancelledResumeSnapshots.delete(
            getResumeSnapshotKey({ guildId: player.guildId, botId: client.botId })
        );
        await removeSavedSession(player.guildId, client.botId);
        return;
    }

    const snapshot = {
        guildId: player.guildId,
        botId: client.botId,
        voiceChannelId: player.voiceChannel || null,
        textChannelId:
            player.assignedTextChannel || player.textChannel || null,
        sessionOwnerId:
            coordinator.getSessionDJ(player.voiceChannel) ||
            current?.requesterId ||
            null,
        currentTrack: current,
        queue,
        loopQueueRepeat,
        loopMode: normalizeLoopMode(player.loop),
        autoplayEnabled: Boolean(player.autoplayEnabled),
        autoplayRequesterId: player.autoplayRequesterId || null,
        positionMs: Math.max(
            0,
            Number(
                player.paused && Number.isFinite(Number(player.pausedAtPosition))
                    ? player.pausedAtPosition
                    : player.position
            ) || 0
        ),
        volume: Number.isFinite(Number(player.volume))
            ? Math.max(0, Number(player.volume))
            : 75,
        savedAt: Date.now(),
    };

    cancelledResumeSnapshots.delete(getResumeSnapshotKey(snapshot));
    await getDB()
        .collection("playbackSessions")
        .updateOne(
            { guildId: player.guildId, botId: client.botId },
            { $set: snapshot },
            { upsert: true }
        );
}

function persistPlayer(client, player) {
    if (
        !client ||
        !player?.guildId ||
        player._restoringSession ||
        player._pendingResumeSnapshot
    ) {
        return Promise.resolve();
    }

    const previous = player._sessionPersistPromise || Promise.resolve();
    const persistence = previous
        .catch((error) => {
            console.error(
                `[euphire] Previous playback persistence failed for ${player.guildId}:`,
                error.message
            );
        })
        .then(() => writePlayerSnapshot(client, player));

    player._sessionPersistPromise = persistence;
    return persistence.finally(() => {
        if (player._sessionPersistPromise === persistence) {
            player._sessionPersistPromise = null;
        }
    });
}

function schedulePersist(client, player) {
    if (player._restoringSession) return;

    clearTimeout(player._sessionPersistTimeout);
    player._sessionPersistTimeout = setTimeout(() => {
        player._sessionPersistTimeout = null;
        persistPlayer(client, player).catch((err) => {
            console.error(
                `[euphire] Failed to persist playback session for ${player.guildId}:`,
                err.message
            );
        });
    }, PERSIST_DEBOUNCE_MS);
}

function installPlayerPersistence(client, player) {
    if (!player?.queue || player._sessionPersistenceInstalled) return;

    player._sessionPersistenceInstalled = true;
    const queue = player.queue;
    const mutators = [
        "add",
        "push",
        "pop",
        "shift",
        "unshift",
        "splice",
        "clear",
        "remove",
        "move",
        "shuffle",
    ];

    for (const name of mutators) {
        const original = queue[name];
        if (typeof original !== "function") continue;

        queue[name] = function (...args) {
            const result = original.apply(this, args);
            schedulePersist(client, player);
            return result;
        };
    }
}

async function checkpointClient(client) {
    const players = Array.from(client?.riffy?.players?.values?.() || []);
    for (const player of players) {
        await persistPlayer(client, player);
    }
}

async function checkpointAllClients(clients) {
    for (const client of clients) {
        await checkpointClient(client);
    }
}

function resolveSavedTrack(client, savedTrack) {
    if (savedTrack?.encoded) {
        const nodes = [...client.riffy.nodeMap.values()];
        const node = nodes.find((candidate) => candidate.connected) || nodes[0];
        if (!node) {
            throw new Error("No Lavalink node is available to restore a saved track.");
        }

        const requester = savedTrack.requesterId
            ? {
                  id: savedTrack.requesterId,
                  username: savedTrack.requesterName || "Unknown",
              }
            : null;
        const track = new Track(
            {
                encoded: savedTrack.encoded,
                info: {
                    identifier: savedTrack.identifier,
                    isSeekable: savedTrack.isSeekable,
                    author: savedTrack.author,
                    length: savedTrack.length,
                    isStream: savedTrack.isStream,
                    position: 0,
                    title: savedTrack.title,
                    uri: savedTrack.uri,
                    sourceName: savedTrack.sourceName,
                    isrc: savedTrack.isrc,
                },
            },
            requester,
            node
        );
        Object.assign(track.info, {
            spotifyTitle: savedTrack.spotifyTitle,
            spotifyArtist: savedTrack.spotifyArtist,
            spotifyUrl: savedTrack.spotifyUrl,
            spotifyArtworkUrl: savedTrack.spotifyArtworkUrl,
            spotifyTrimEndMs:
                Number(savedTrack.spotifyTrimEndMs) || undefined,
            displayTitle: savedTrack.displayTitle,
            displayAuthor: savedTrack.displayAuthor,
            playbackOptions: savedTrack.playbackOptions || undefined,
        });
        return Promise.resolve(track);
    }

    if (!savedTrack?.uri) return Promise.resolve(null);

    return client.riffy
        .resolve({
            query: savedTrack.uri,
            requester: savedTrack.requesterId
                ? { id: savedTrack.requesterId }
                : null,
        })
        .then((result) => {
            const tracks = result?.tracks || [];
            const track =
                tracks.find(
                    (candidate) =>
                        candidate.info?.identifier === savedTrack.identifier
                ) ||
                tracks.find(
                    (candidate) => candidate.info?.uri === savedTrack.uri
                ) ||
                tracks[0];

            if (track && savedTrack.requesterId) {
                track.info.requester = {
                    id: savedTrack.requesterId,
                    username: savedTrack.requesterName || "Unknown",
                };
            }
            return track || null;
        });
}

async function prepareSnapshot(client, snapshot) {
    if (!client?.isReady?.()) {
        throw new Error("The session's bot is not connected to Discord yet.");
    }
    if (isResumeSnapshotCancelled(snapshot)) return null;
    if (!snapshot.voiceChannelId) {
        throw new Error("The saved session has no voice channel.");
    }
    const guild = client.guilds.cache.get(snapshot.guildId);
    if (!guild) {
        throw new Error("The saved guild is not available to this bot.");
    }

    let voiceChannel;
    try {
        voiceChannel = await guild.channels.fetch(snapshot.voiceChannelId);
    } catch (error) {
        throw new Error(
            `Cannot access saved voice channel ${snapshot.voiceChannelId} in guild ${snapshot.guildId}: ${error.message}`
        );
    }
    if (isResumeSnapshotCancelled(snapshot)) return null;
    if (!voiceChannel?.isVoiceBased?.()) {
        throw new Error(
            `Saved channel ${snapshot.voiceChannelId} is missing or is no longer a voice channel.`
        );
    }

    const botMember = await guild.members.fetchMe();
    if (isResumeSnapshotCancelled(snapshot)) return null;
    const voicePermissions = voiceChannel.permissionsFor(botMember);
    if (
        !voicePermissions?.has([
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.Connect,
        ])
    ) {
        throw new Error(
            `The bot lacks View Channel or Connect permission for saved voice channel ${snapshot.voiceChannelId}.`
        );
    }

    const existingPlayer = client.riffy?.players?.get(snapshot.guildId);
    if (existingPlayer?._pendingResumeSnapshot) return existingPlayer;
    if (existingPlayer) delete existingPlayer._cancelPendingResume;

    await waitForNode(client.riffy);
    if (isResumeSnapshotCancelled(snapshot)) return null;

    const guildData = getGuildData(snapshot.guildId);
    const guildDoc = await getDB()
        .collection("guildData")
        .findOne({ guildId: snapshot.guildId });
    if (isResumeSnapshotCancelled(snapshot)) return null;
    if (guildDoc) Object.assign(guildData, guildDoc);

    const userId =
        snapshot.sessionOwnerId ||
        coordinator.getSessionDJ(snapshot.voiceChannelId) ||
        snapshot.currentTrack?.requesterId ||
        snapshot.queue?.[0]?.requesterId;
    if (userId && !snapshot.sessionOwnerId) {
        snapshot.sessionOwnerId = String(userId);
        await getDB().collection("playbackSessions").updateOne(
            { guildId: snapshot.guildId, botId: snapshot.botId },
            { $set: { sessionOwnerId: String(userId) } }
        );
        if (isResumeSnapshotCancelled(snapshot)) return null;
    }

    const reserved = await coordinator.reserveSpecificBot(
        snapshot.voiceChannelId,
        userId,
        client.botId,
        snapshot.guildId,
        true
    );
    if (!reserved) {
        throw new Error("Could not reserve the bot for the saved voice channel.");
    }
    if (isResumeSnapshotCancelled(snapshot)) {
        await coordinator.releaseBot(snapshot.voiceChannelId, client.botId);
        return null;
    }

    const { ensurePlayer } = require("./playback");
    const player = await ensurePlayer(client, {
        guildId: snapshot.guildId,
        voiceChannelId: snapshot.voiceChannelId,
        textChannelId: snapshot.textChannelId,
        volume: Number.isFinite(Number(snapshot.volume))
            ? Number(snapshot.volume)
            : guildData.volume || 75,
        requesterId: userId,
        restoringSession: true,
    });

    if (isResumeSnapshotCancelled(snapshot) || player._cancelPendingResume) {
        if (!player._cancelPendingResume) {
            await cancelPendingResumePlayer(client, player, snapshot);
        }
        return null;
    }

    player.assignedTextChannel = snapshot.textChannelId || null;
    player._restoringSession = true;
    player.setLoop(
        normalizeLoopMode(snapshot.loopMode ?? guildData.loop)
    );
    player.autoplayEnabled = Boolean(snapshot.autoplayEnabled);
    player.autoplayRequesterId = snapshot.autoplayRequesterId || null;
    player.queue.clear();
    player._queueLoopRepeatTracks = [];

    const tracksToRestore = [
        snapshot.currentTrack,
        ...(Array.isArray(snapshot.queue) ? snapshot.queue : []),
    ].filter(Boolean);
    const resolvedTracks = [];
    let currentTrackRestored = false;
    for (let index = 0; index < tracksToRestore.length; index += 1) {
        const savedTrack = tracksToRestore[index];
        try {
            const track = await resolveSavedTrack(client, savedTrack);
            if (track) {
                resolvedTracks.push(track);
                if (index === 0 && snapshot.currentTrack) {
                    currentTrackRestored = true;
                }
            } else {
                console.warn(
                    `[euphire] Could not resolve saved track "${savedTrack.title}" in guild ${snapshot.guildId}`
                );
            }
        } catch (err) {
            console.error(
                `[euphire] Failed to resolve saved track "${savedTrack.title}" in guild ${snapshot.guildId}:`,
                err.message
            );
        }
    }

    if (isResumeSnapshotCancelled(snapshot) || player._cancelPendingResume) {
        if (!player._cancelPendingResume) {
            await cancelPendingResumePlayer(client, player, snapshot);
        }
        return null;
    }

    for (const track of resolvedTracks) {
        player.queue.add(track);
    }
    if (player.loop === "queue" && Array.isArray(snapshot.loopQueueRepeat)) {
        for (const savedTrack of snapshot.loopQueueRepeat) {
            try {
                const track = await resolveSavedTrack(client, savedTrack);
                if (track) {
                    player._queueLoopRepeatTracks.push(track);
                } else {
                    console.warn(
                        `[euphire] Could not resolve saved repeat track "${savedTrack.title}" in guild ${snapshot.guildId}`
                    );
                }
            } catch (error) {
                console.error(
                    `[euphire] Failed to resolve saved repeat track "${savedTrack.title}" in guild ${snapshot.guildId}:`,
                    error.message
                );
            }
        }
    }
    player._restoringSession = false;

    if (resolvedTracks.length === 0 && player._queueLoopRepeatTracks.length) {
        for (const track of player._queueLoopRepeatTracks) {
            player.queue.add(track);
        }
        player._queueLoopRepeatTracks = [];
    }

    if (resolvedTracks.length === 0) {
        await removeSavedSession(
            snapshot.guildId,
            snapshot.botId || client.botId
        );
        await coordinator.releaseBot(
            snapshot.voiceChannelId,
            snapshot.botId || client.botId
        );
        player.destroy();
        throw new Error("None of the saved tracks are available anymore.");
    }

    player._pendingResumeSnapshot = {
        ...snapshot,
        currentTrackRestored,
    };
    scheduleResumeTimeout(client, player, snapshot);
    console.log(
        `[euphire] Prepared saved session for guild ${snapshot.guildId} (${resolvedTracks.length} track(s)); waiting for the owner to resume`
    );
    return player;
}

async function sendResumePrompt(client, snapshot) {
    const userId =
        snapshot.sessionOwnerId ||
        snapshot.currentTrack?.requesterId ||
        snapshot.queue?.[0]?.requesterId;
    if (!userId) {
        console.warn(
            `[euphire] Cannot notify the owner of the saved session for guild ${snapshot.guildId}: no owner ID was saved`
        );
        return false;
    }

    const guild = client.guilds.cache.get(snapshot.guildId);
    if (!guild) return false;

    let channel = snapshot.textChannelId
        ? guild.channels.cache.get(snapshot.textChannelId)
        : null;
    if (!channel && snapshot.textChannelId) {
        try {
            channel = await guild.channels.fetch(snapshot.textChannelId);
        } catch (error) {
            console.warn(
                `[euphire] Could not fetch the saved session text channel for guild ${snapshot.guildId}:`,
                error.message
            );
        }
    }
    if (!channel?.send) channel = guild.systemChannel;
    if (!channel?.send) {
        console.warn(
            `[euphire] Cannot notify the owner of the saved session for guild ${snapshot.guildId}: no sendable text channel is available`
        );
        return false;
    }

    const embed = new EmbedBuilder()
        .setColor(config.accentColor || 0x2b2d31)
        .setTitle("Your saved session is ready")
        .setDescription(
            "I’m back in your voice channel with your saved music session ready. " +
            "Run **`e!resumesession`** within 3 minutes to continue, or I’ll leave the voice channel."
        );

    const payload = {
        content: `<@${userId}>`,
        embeds: [embed],
        allowedMentions: { parse: [], users: [String(userId)] },
    };

    try {
        await channel.send(payload);
        return true;
    } catch (error) {
        console.warn(
            `[euphire] Could not send the resume prompt to text channel ${channel.id} in guild ${snapshot.guildId}:`,
            error.message
        );
    }

    const fallbackChannel = guild.systemChannel;
    if (!fallbackChannel?.send || fallbackChannel.id === channel.id) {
        console.warn(
            `[euphire] No alternate sendable text channel is available for the resume prompt in guild ${snapshot.guildId}.`
        );
        return false;
    }

    try {
        await fallbackChannel.send(payload);
        return true;
    } catch (error) {
        console.error(
            `[euphire] Could not send the resume prompt to system channel ${fallbackChannel.id} in guild ${snapshot.guildId}:`,
            error.message
        );
        return false;
    }
}

async function restoreClientSessions(client) {
    await waitForNode(client.riffy, 60000);
    const playbackSessions = getDB().collection("playbackSessions");
    const snapshots = await playbackSessions
        .find({ botId: client.botId })
        .toArray();

    for (const snapshot of snapshots) {
        if (isResumeSnapshotCancelled(snapshot)) continue;
        const stillSaved = await playbackSessions.findOne({
            guildId: snapshot.guildId,
            botId: snapshot.botId,
        });
        if (!stillSaved || isResumeSnapshotCancelled(snapshot)) continue;

        let player;
        try {
            player = await prepareSnapshot(client, snapshot);
        } catch (err) {
            console.error(
                `[euphire] Could not restore saved session for guild ${snapshot.guildId}:`,
                err.message
            );
            continue;
        }
        if (
            !player ||
            player._cancelPendingResume ||
            isResumeSnapshotCancelled(snapshot)
        ) {
            continue;
        }

        if (!client._resumePromptedGuilds) {
            client._resumePromptedGuilds = new Set();
        }
        if (
            player._cancelPendingResume ||
            !player._pendingResumeSnapshot ||
            isResumeSnapshotCancelled(snapshot)
        ) {
            continue;
        }
        if (!client._resumePromptedGuilds.has(snapshot.guildId)) {
            try {
                const sent = await sendResumePrompt(client, snapshot);
                if (sent) {
                    client._resumePromptedGuilds.add(snapshot.guildId);
                }
            } catch (err) {
                console.error(
                    `[euphire] Saved session restored, but the resume prompt failed for guild ${snapshot.guildId}:`,
                    err.message
                );
            }
        }
    }
}

async function cancelAllSavedResumeSessions() {
    const playbackSessions = getDB().collection("playbackSessions");
    const snapshots = await playbackSessions
        .find(
            {},
            { projection: { guildId: 1, botId: 1, voiceChannelId: 1 } }
        )
        .toArray();
    for (const snapshot of snapshots) {
        cancelledResumeSnapshots.add(getResumeSnapshotKey(snapshot));
    }

    const deletion = await playbackSessions.deleteMany({});
    const result = {
        snapshotsCleared: deletion.deletedCount || 0,
        pendingRestoresCancelled: 0,
        botsDisconnected: 0,
        failures: [],
    };

    for (const client of coordinator.getAllClients()) {
        const players = Array.from(client.riffy?.players?.values?.() || []);
        for (const player of players) {
            const snapshot = player._pendingResumeSnapshot || {
                guildId: player.guildId,
                botId: client.botId,
                voiceChannelId: player.voiceChannel,
            };
            if (!player._pendingResumeSnapshot && !player._restoringSession) {
                continue;
            }

            cancelledResumeSnapshots.add(getResumeSnapshotKey(snapshot));
            result.pendingRestoresCancelled += 1;
            const cancelled = await cancelPendingResumePlayer(
                client,
                player,
                snapshot
            );
            if (!cancelled.alreadyCancelling) {
                result.botsDisconnected += 1;
            }
            for (const error of cancelled.errors) {
                result.failures.push({
                    guildId: player.guildId,
                    botId: client.botId,
                    error,
                });
            }
        }
    }

    return result;
}

function startCheckpointing(client) {
    if (client._playbackCheckpointInterval) return;

    client._playbackCheckpointInterval = setInterval(() => {
        checkpointClient(client).catch((err) => {
            console.error(
                `[euphire] Playback checkpoint failed for ${client.botId}:`,
                err.message
            );
        });
    }, CHECKPOINT_INTERVAL_MS);
}

async function resumeGuildSession(guildId, userId, voiceChannelId = null) {
    const snapshots = await getDB()
        .collection("playbackSessions")
        .find({ guildId })
        .toArray();
    if (snapshots.length === 0) return null;

    let snapshot;
    if (voiceChannelId) {
        snapshot = snapshots.find(
            (savedSession) => savedSession.voiceChannelId === voiceChannelId
        );
        if (!snapshot) {
            throw new Error(
                "There is no saved music session for your current voice channel."
            );
        }
    } else if (snapshots.length === 1) {
        [snapshot] = snapshots;
    } else {
        throw new Error(
            "Join the voice channel where the Euphie session is waiting, then run this command again."
        );
    }

    if (!snapshot) return null;
    if (isResumeSnapshotCancelled(snapshot)) return null;
    if (
        snapshot.sessionOwnerId &&
        String(snapshot.sessionOwnerId) !== String(userId)
    ) {
        throw new Error("Only the session owner can resume this session.");
    }

    const client = coordinator.getClient(snapshot.botId);
    if (!client) {
        throw new Error("The bot assigned to this saved session is unavailable.");
    }

    const existingPlayer = client.riffy?.players?.get(guildId);
    if (existingPlayer?.playing) {
        return existingPlayer;
    }
    if (existingPlayer?.paused) {
        const position = existingPlayer.position;
        await existingPlayer.pause(false);
        markPlayerPositionUpdated(existingPlayer, position);
        clearPlayerPauseTimeout(existingPlayer);
        await persistPlayer(client, existingPlayer);
        return existingPlayer;
    }

    const player =
        existingPlayer?._pendingResumeSnapshot
            ? existingPlayer
            : await prepareSnapshot(client, snapshot);
    if (
        !player ||
        player._cancelPendingResume ||
        isResumeSnapshotCancelled(snapshot)
    ) {
        return null;
    }
    const pendingSnapshot = player._pendingResumeSnapshot || snapshot;
    clearResumeTimeout(player);
    await player.play();
    markPlayerPositionUpdated(player, player.position);
    if (
        player._cancelPendingResume ||
        player._pendingResumeSnapshot !== pendingSnapshot ||
        isResumeSnapshotCancelled(snapshot)
    ) {
        return null;
    }

    if (
        pendingSnapshot.currentTrackRestored !== false &&
        pendingSnapshot.positionMs > 0 &&
        player.current
    ) {
        const trackLength = Number(player.current.info.length);
        if (trackLength > 0) {
            const position = Math.min(
                pendingSnapshot.positionMs,
                Math.max(0, trackLength - 1000)
            );
            player.seek(position);
            markPlayerPositionUpdated(player, position);
        }
    }

    delete player._pendingResumeSnapshot;
    delete player._cancelPendingResume;
    await persistPlayer(client, player);
    console.log(
        `[euphire] Resumed saved session for guild ${guildId} after owner confirmation`
    );
    return player;
}

module.exports = {
    cancelPendingResume,
    cancelAllSavedResumeSessions,
    checkpointAllClients,
    installPlayerPersistence,
    persistPlayer,
    removeSavedSession,
    resolveSavedTrack,
    resumeGuildSession,
    restoreClientSessions,
    saveRecentlyPlayedTrack,
    startCheckpointing,
};
