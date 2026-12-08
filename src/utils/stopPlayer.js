const { endSession } = require("./mongoStats");
const {
    cancelPendingResume,
    removeSavedSession,
} = require("./playbackRecovery");
const {
    markIntentionalDisconnect,
    clearPlayerPauseTimeout,
    clearPlayerIdleTimeout,
} = require("./playback");

function initiatePlayerStop(player) {
    cancelPendingResume(player);
    clearTimeout(player._sessionPersistTimeout);
    player._sessionPersistTimeout = null;

    const sessionId = player.currentSessionId;
    const listenedMs = player.position ||
        (player.sessionStartedAt ? Date.now() - player.sessionStartedAt : 0);

    player.currentSessionId = null;
    player.leaveAfterQueueEnd = false;
    player._stoppingPlayer = true;
    player.queue?.clear?.();
    clearPlayerPauseTimeout(player);
    clearPlayerIdleTimeout(player, null);

    try {
        player.stop?.();
    } catch (error) {
        console.error(
            `[euphire] Could not stop playback immediately for ${player.guildId}:`,
            error
        );
    }

    return { sessionId, listenedMs };
}

async function finishPlayerStop(client, player, guildId, action, session) {
    if (session.sessionId) {
        try {
            await endSession(
                session.sessionId,
                false,
                session.listenedMs
            );
        } catch (error) {
            console.error(
                `[euphire] Failed to end stats session on ${action}:`,
                error.message
            );
        }
    }

    await removeSavedSession(guildId, client.botId).catch((error) => {
        console.error(
            `[euphire] Failed to remove saved playback after ${action}:`,
            error.message
        );
    });

    markIntentionalDisconnect(player);
    try {
        await player.destroy?.();
    } catch (error) {
        console.error(
            `[euphire] Could not disconnect ${client.botId} after ${action}:`,
            error
        );
    } finally {
        delete player._stoppingPlayer;
    }
}

module.exports = { initiatePlayerStop, finishPlayerStop };
