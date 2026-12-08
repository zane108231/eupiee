const { getGuildData, deleteGuildData } = require("../utils/mongoGuildData");
const { EmbedBuilder } = require("discord.js");
const { getEffectiveSessionSettings } = require("../utils/sessionSettings");
const { addSessionParticipant, removeSessionParticipant } = require("../utils/mongoStats");
const coordinator = require("../utils/mongoCoordinator");
const {
    getHumanVoiceMembers,
    isHumanVoiceMember,
} = require("../utils/voiceMembers");
const recentDisconnectNotices = new Set();

async function clearVoiceStatusIfNoEuphieBots(
    guild,
    voiceChannelId,
    departingBotUserId,
    preferredClient
) {
    if (!guild || !voiceChannelId) return false;

    const botClients = coordinator.getAllClients();
    const channel = guild.channels.cache.get(voiceChannelId);
    const anotherEuphieBotIsPresent = botClients.some((botClient) => {
        const botUserId = botClient.user?.id;
        if (!botUserId || botUserId === departingBotUserId) return false;

        const botMembers = [
            guild.members?.cache?.get(botUserId),
            botClient.guilds?.cache?.get(guild.id)?.members?.cache?.get(botUserId),
        ];
        return (
            botMembers.some(
                (botMember) =>
                    botMember?.voice?.channelId === voiceChannelId
            ) || Boolean(channel?.members?.has(botUserId))
        );
    });
    if (anotherEuphieBotIsPresent) return false;

    const clients = Array.from(new Set([preferredClient, ...botClients])).filter(
        (botClient) =>
            botClient?.rest?.put &&
            (botClient === preferredClient ||
                botClient.guilds?.cache?.has(guild.id))
    );
    if (clients.length === 0) {
        console.warn(
            `[euphire] No available Euphie client could clear voice status for channel ${voiceChannelId}.`
        );
        return false;
    }

    for (const botClient of clients) {
        try {
            await botClient.rest.put(
                `/channels/${voiceChannelId}/voice-status`,
                { body: { status: "" } }
            );
            return true;
        } catch (error) {
            console.warn(
                `[euphire] Could not clear voice status for ${voiceChannelId} using bot ${botClient.botId || "unknown"}:`,
                error.message
            );
        }
    }

    return false;
}

module.exports = {
    name: "voiceStateUpdate",
    clearVoiceStatusIfNoEuphieBots,
    async execute(client, oldState, newState) {
        // Track shared listening: user joins/leaves voice channel while music is playing
        const member = newState.member || oldState.member;
        if (oldState.id !== client.user.id && isHumanVoiceMember(member)) {
            let player = client.riffy?.players?.get(oldState.guild.id);
            if (!player) {
                for (const c of coordinator.getAllClients()) {
                    const p = c.riffy?.players?.get(oldState.guild.id);
                    if (p) {
                        player = p;
                        break;
                    }
                }
            }

            if (player && player.playing && !player.paused) {
                const sessionId = player.currentSessionId;
                if (player.voiceChannel) {
                    const joinedVC = newState.channelId === player.voiceChannel && oldState.channelId !== player.voiceChannel;
                    const leftVC = oldState.channelId === player.voiceChannel && newState.channelId !== player.voiceChannel;

                    if (joinedVC) {
                        if (sessionId) {
                            addSessionParticipant(sessionId, newState.id).catch(() => {});
                        }
                        // Update Last.fm now playing immediately for user who joined
                        const { getUserData } = require("../utils/mongoUserData");
                        const { updateNowPlaying } = require("../utils/lastfm");
                        getUserData(newState.id).then(async (userData) => {
                            if (userData?.lastfmSessionKey && player.current?.info) {
                                const trackInfo = player.current.info;
                                let artist = trackInfo.author || "Unknown";
                                let trackName = trackInfo.title || "Unknown";
                                if ((artist === "Unknown" || artist.includes("- Topic")) && trackName.includes(" - ")) {
                                    const parts = trackName.split(" - ");
                                    if (parts.length >= 2) {
                                        artist = parts[0].trim();
                                        trackName = parts.slice(1).join(" - ").trim();
                                    }
                                }
                                await updateNowPlaying(
                                    userData.lastfmSessionKey,
                                    artist,
                                    trackName,
                                    trackInfo.album || null,
                                    trackInfo.length || 0
                                );
                            }
                        }).catch(() => {});
                    } else if (leftVC && sessionId) {
                        removeSessionParticipant(sessionId, oldState.id).catch(() => {});
                    }
                }
            }
        }

        // Check if all non-bot humans left a voice channel containing a bot
        if (
            oldState.channelId &&
            oldState.channelId !== newState.channelId &&
            isHumanVoiceMember(member)
        ) {
            const leftChannel = oldState.guild.channels.cache.get(oldState.channelId);
            if (leftChannel) {
                const sessionOwner = coordinator.resolveSessionOwner(oldState.channelId, oldState.guild);
                if (sessionOwner) {
                    const humans = getHumanVoiceMembers(
                        oldState.guild,
                        leftChannel
                    ).filter((human) => human.id !== oldState.id);
                    if (humans.length === 0) {
                        const targetClient = coordinator.getClient(sessionOwner) || client;
                        const player = targetClient.riffy?.players?.get(oldState.guild.id);
                        if (player) {
                            const guildData = getGuildData(oldState.guild.id);
                            const { setPlayerIdleTimeout } = require("../utils/playback");
                            setPlayerIdleTimeout(targetClient, player, guildData, "empty");
                        }
                    }
                }
            }
        }

        // Check if a human rejoined a voice channel with a bot (cancel empty timeout)
        if (newState.channelId && newState.channelId !== oldState.channelId && isHumanVoiceMember(member)) {
            const joinedChannel = newState.guild.channels.cache.get(newState.channelId);
            if (joinedChannel) {
                const sessionOwner = coordinator.resolveSessionOwner(newState.channelId, newState.guild);
                if (sessionOwner) {
                    const targetClient = coordinator.getClient(sessionOwner) || client;
                    const player = targetClient.riffy?.players?.get(newState.guild.id);
                    if (player) {
                        const guildData = getGuildData(newState.guild.id);
                        const {
                            clearPlayerIdleTimeout,
                            setPlayerIdleTimeout,
                        } = require("../utils/playback");
                        clearPlayerIdleTimeout(player, guildData);
                        if (
                            !player.playing &&
                            !player.paused &&
                            !(player.queue && player.queue.length > 0)
                        ) {
                            setPlayerIdleTimeout(
                                targetClient,
                                player,
                                guildData,
                                "idle"
                            );
                        }
                    }
                }
            }
        }

        // Check if ANY bot client was disconnected from a voice channel
        let disconnectedBotId = null;
        for (const [id, c] of coordinator.clients) {
            if (c.user && c.user.id === oldState.id) {
                disconnectedBotId = id;
                break;
            }
        }
        if (!disconnectedBotId && oldState.id === client.user.id) {
            disconnectedBotId = client.botId;
        }

        if (
            disconnectedBotId === client.botId &&
            oldState.channelId &&
            !newState.channelId
        ) {
            const targetClient = coordinator.getClient(disconnectedBotId) || client;
            const player = targetClient.riffy?.players?.get(oldState.guild.id);
            const wasMarkedIntentional = require("../utils/playback")
                .consumeIntentionalDisconnect(
                    oldState.guild.id,
                    oldState.channelId
                );
            const wasIntentionalDisconnect = wasMarkedIntentional;
            if (player) {
                if (player.idleTimeout) {
                    clearTimeout(player.idleTimeout);
                    player.idleTimeout = null;
                }
                // End active statistics session with listened time
                if (player.currentSessionId) {
                    const { endSession } = require("../utils/mongoStats");
                    const listenedMs = player.position || (player.sessionStartedAt ? Date.now() - player.sessionStartedAt : 0);
                    try {
                        await endSession(player.currentSessionId, false, listenedMs);
                    } catch (error) {
                        console.error(
                            `[euphire] Failed to end stats session after ${disconnectedBotId} was manually disconnected:`,
                            error
                        );
                    }
                    player.currentSessionId = null;
                }
            }

            // Cleanly release bot from coordinator and mark available
            const noticeKey =
                `${disconnectedBotId}:${oldState.guild.id}:${oldState.channelId}`;
            if (
                !wasIntentionalDisconnect &&
                !recentDisconnectNotices.has(noticeKey)
            ) {
                console.log(`[euphire] Manual VC disconnect detected for bot ${disconnectedBotId} from VC ${oldState.channelId}`);
                recentDisconnectNotices.add(noticeKey);
                const noticeCleanup = setTimeout(
                    () => recentDisconnectNotices.delete(noticeKey),
                    30000
                );
                noticeCleanup.unref?.();

                const textChannelId =
                    player?.assignedTextChannel ||
                    player?.textChannel ||
                    player?.playerChannelId ||
                    coordinator.getSessionChannel(oldState.channelId);
                let textChannel = textChannelId
                    ? targetClient.channels.cache.get(textChannelId)
                    : null;
                if (!textChannel && textChannelId) {
                    try {
                        textChannel = await targetClient.channels.fetch(
                            textChannelId
                        );
                    } catch (error) {
                        console.warn(
                            `[euphire] Could not fetch disconnect notification channel ${textChannelId}:`,
                            error.message
                        );
                    }
                }

                if (textChannel?.send) {
                    try {
                        const embed = new EmbedBuilder()
                            .setColor(0xed4245)
                            .setDescription(
                                "I have been kicked from the voice channel 😟"
                            );
                        await textChannel.send({ embeds: [embed] });
                    } catch (error) {
                        console.error(
                            `[euphire] Could not send voice disconnect notification in guild ${oldState.guild.id}:`,
                            error.message
                        );
                    }
                } else {
                    console.warn(
                        `[euphire] No text channel available for voice disconnect notification in guild ${oldState.guild.id}`
                    );
                }
            }

            await coordinator.releaseBot(oldState.channelId, disconnectedBotId);
            if (player?.voiceChannel && player.voiceChannel !== oldState.channelId) {
                await coordinator.releaseBot(player.voiceChannel, disconnectedBotId);
            }
            const anotherActivePlayer = coordinator.getAllClients().some((otherClient) => {
                if (otherClient === targetClient) return false;
                const otherPlayer = otherClient.riffy?.players?.get(oldState.guild.id);
                return Boolean(otherPlayer?.voiceChannel);
            });
            if (!anotherActivePlayer) {
                const guildData = getGuildData(oldState.guild.id);
                if (guildData.playerMessageId && guildData.playerChannelId) {
                    guildData.playerMessageId = null;
                    guildData.playerChannelId = null;
                }
            }
            if (player) {
                player._stoppingPlayer = true;
                try {
                    await player.destroy();
                } catch (error) {
                    console.error(
                        `[euphire] Failed to destroy disconnected player for ${disconnectedBotId}:`,
                        error
                    );
                } finally {
                    delete player._stoppingPlayer;
                }
            }
            await clearVoiceStatusIfNoEuphieBots(
                oldState.guild,
                oldState.channelId,
                oldState.id,
                targetClient
            );
            if (!coordinator.botSessions.get(disconnectedBotId)?.size) {
                coordinator.markBotAvailable(disconnectedBotId);
            }
            coordinator.updateStatusBoard(oldState.guild.id);
            return;
        }

        // Handle bot being moved between voice channels
        if (
            disconnectedBotId === client.botId &&
            oldState.channelId &&
            newState.channelId &&
            oldState.channelId !== newState.channelId
        ) {
            console.log(`[euphire] Bot ${disconnectedBotId} moved from VC ${oldState.channelId} to ${newState.channelId}`);
            const targetClient = coordinator.getClient(disconnectedBotId) || client;
            await clearVoiceStatusIfNoEuphieBots(
                oldState.guild,
                oldState.channelId,
                oldState.id,
                targetClient
            );
            const player = targetClient.riffy?.players?.get(oldState.guild.id);
            const targetOwner = coordinator.getSessionOwner(newState.channelId);
            const occupiedByOtherBot = coordinator.getAllClients().some(
                (otherClient) =>
                    otherClient.botId !== disconnectedBotId &&
                    coordinator.getBotVoiceChannelInGuild(
                        otherClient.botId,
                        oldState.guild.id
                    ) === newState.channelId
            );
            if (
                (targetOwner && targetOwner !== disconnectedBotId) ||
                occupiedByOtherBot
            ) {
                console.warn(
                    `[euphire] Bot ${disconnectedBotId} moved into VC ${newState.channelId}, already owned by ${targetOwner || "another bot"}`
                );
                player?.setVoiceChannel(oldState.channelId);
                return;
            }

            let moved;
            try {
                moved = await coordinator.moveSession(
                    oldState.channelId,
                    newState.channelId,
                    disconnectedBotId,
                    {
                        guildId: oldState.guild.id,
                        channelId: player?._sessionMoveChannelId || null,
                    }
                );
            } catch (error) {
                console.error(
                    `[euphire] Failed to update session ownership after bot ${disconnectedBotId} moved:`,
                    error
                );
                player?.setVoiceChannel(oldState.channelId);
                return;
            }
            if (!moved) {
                console.error(
                    `[euphire] Could not move session ownership from ${oldState.channelId} to ${newState.channelId}`
                );
                player?.setVoiceChannel(oldState.channelId);
                return;
            }

            if (player) {
                player.voiceChannel = newState.channelId;
                const oldChannel = oldState.guild.channels.cache.get(
                    oldState.channelId
                );
                const newChannel = newState.guild.channels.cache.get(
                    newState.channelId
                );
                const newHumans = getHumanVoiceMembers(
                    newState.guild,
                    newChannel
                );
                if (player.currentSessionId) {
                    await Promise.all([
                        ...getHumanVoiceMembers(oldState.guild, oldChannel).map(
                            (human) =>
                                removeSessionParticipant(
                                    player.currentSessionId,
                                    human.id
                                )
                        ),
                        ...newHumans.map(
                            (human) =>
                                addSessionParticipant(
                                    player.currentSessionId,
                                    human.id
                                )
                        ),
                    ]);
                }
                const guildData = getGuildData(oldState.guild.id);
                const voiceStatusSettings = getEffectiveSessionSettings(
                    guildData,
                    coordinator.getSessionDJ(newState.channelId),
                    newState.channelId
                );
                const { updateVoiceStatus } = require("../handlers/playerHandler");
                if (voiceStatusSettings.voiceStatusAnnounce) {
                    await updateVoiceStatus(
                        targetClient,
                        player,
                        player.playing ? player.current : null,
                        voiceStatusSettings
                    );
                }
                const {
                    clearPlayerIdleTimeout,
                    setPlayerIdleTimeout,
                } = require("../utils/playback");
                clearPlayerIdleTimeout(player, guildData);
                if (newHumans.length === 0) {
                    setPlayerIdleTimeout(
                        targetClient,
                        player,
                        guildData,
                        "empty"
                    );
                }
            }
        }
    },
};
