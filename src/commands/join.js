const { SlashCommandBuilder, MessageFlags, EmbedBuilder } = require("discord.js");
const {
    ensurePlayer,
    getOccupiedVoiceChannel,
    getVoiceChannelBotMember,
    setAnnounceChannel,
    buildNoBotsAvailablePayload,
} = require("../utils/playback");
const { getGuildData, saveGuildData } = require("../utils/mongoGuildData");
const coordinator = require("../utils/mongoCoordinator");
const { isDBConnected } = require("../utils/database");

function createSummonedEmbed() {
    return new EmbedBuilder()
        .setColor(0x57F287)
        .setDescription("I have been summoned");
}

function createAlreadyHereEmbed() {
    return new EmbedBuilder()
        .setColor(0x57F287)
        .setDescription("I am already here");
}

function waitForPlayerMove(riffy, player, voiceChannelId, timeoutMs = 15000) {
    let timer;
    let listener;
    let resolveMove;
    let rejectMove;
    let settled = false;

    const cleanup = () => {
        clearTimeout(timer);
        riffy.off("playerMove", listener);
    };
    const promise = new Promise((resolve, reject) => {
        resolveMove = resolve;
        rejectMove = reject;
        listener = (movedPlayer, _oldChannelId, newChannelId) => {
            if (movedPlayer !== player || newChannelId !== voiceChannelId) {
                return;
            }
            settled = true;
            cleanup();
            resolve(true);
        };
        timer = setTimeout(() => {
            settled = true;
            cleanup();
            reject(new Error("Timed out waiting for Euphie to move voice channels."));
        }, timeoutMs);
        riffy.on("playerMove", listener);
    });

    return {
        promise,
        cancel() {
            if (settled) return;
            settled = true;
            cleanup();
            resolveMove(false);
        },
    };
}

function waitForConnectionRestored(player, timeoutMs = 15000) {
    let timer;
    let settled = false;
    let listener;
    let resolveConnection;
    let rejectConnection;

    const cleanup = () => {
        clearTimeout(timer);
        player.off("connectionRestored", listener);
    };
    const promise = new Promise((resolve, reject) => {
        resolveConnection = resolve;
        rejectConnection = reject;
        listener = () => {
            settled = true;
            cleanup();
            resolve(true);
        };
        timer = setTimeout(() => {
            settled = true;
            cleanup();
            reject(new Error("Timed out waiting for the moved player connection to recover."));
        }, timeoutMs);
        player.on("connectionRestored", listener);
    });

    return {
        promise,
        cancel() {
            if (settled) return;
            settled = true;
            cleanup();
            resolveConnection(false);
        },
    };
}

async function waitForSessionMove(oldVoiceChannelId, newVoiceChannelId, botId) {
    const timeoutAt = Date.now() + 15000;
    while (Date.now() < timeoutAt) {
        if (
            coordinator.getSessionOwner(newVoiceChannelId) === botId &&
            !coordinator.getSessionOwner(oldVoiceChannelId)
        ) {
            return;
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error("The moved session was not registered in the new voice channel.");
}

async function moveOwnedSession(interaction, ownedSession) {
    const guildId = interaction.guild.id;
    const newVoiceChannelId = interaction.member.voice.channel.id;
    const ownerClient = coordinator.getClient(ownedSession.botId);
    const player = ownerClient?.riffy?.players?.get(guildId);

    if (!player || player.voiceChannel !== ownedSession.voiceChannelId) {
        throw new Error("Your existing Euphie session could not be found to move.");
    }

    await getVoiceChannelBotMember(
        ownerClient,
        guildId,
        newVoiceChannelId,
        interaction.member.voice.channel
    );

    const oldVoiceChannelId = ownedSession.voiceChannelId;
    const oldTextChannelId = player.textChannel;
    const oldAssignedTextChannelId = player.assignedTextChannel;
    const wasPaused = player.paused;
    player._sessionMoveChannelId = interaction.channel.id;
    player.setTextChannel(interaction.channel.id);
    player.assignedTextChannel = interaction.channel.id;

    const moveWait = waitForPlayerMove(
        ownerClient.riffy,
        player,
        newVoiceChannelId
    );
    const connectionWait = wasPaused
        ? waitForConnectionRestored(player)
        : null;
    try {
        player.setVoiceChannel(newVoiceChannelId, {
            deaf: true,
            mute: false,
        });
        await moveWait.promise;
        await waitForSessionMove(
            oldVoiceChannelId,
            newVoiceChannelId,
            ownedSession.botId
        );
        if (connectionWait) {
            await connectionWait.promise;
            if (!player.paused) {
                await player.pause(true);
            }
        }
    } catch (error) {
        moveWait.cancel();
        connectionWait?.cancel();
        delete player._sessionMoveChannelId;
        if (player.voiceChannel === newVoiceChannelId) {
            player.setVoiceChannel(oldVoiceChannelId);
        }
        player.textChannel = oldTextChannelId;
        player.assignedTextChannel = oldAssignedTextChannelId;
        throw error;
    }
    delete player._sessionMoveChannelId;

    const guildData = getGuildData(guildId);
    setAnnounceChannel(player, guildData, interaction.channel.id);
    guildData.djOwnerId = interaction.user.id;
    guildData.cannotSendPlayer = false;
    const sessionChannelSaved = await coordinator.setSessionChannel(
        newVoiceChannelId,
        interaction.channel.id
    );
    if (!sessionChannelSaved) {
        console.error(
            `[euphire] Failed to save the text channel for moved session ${newVoiceChannelId}.`
        );
    }
    try {
        await saveGuildData(guildId, guildData);
    } catch (error) {
        console.error(
            `[euphire] Failed to save guild settings after moving session ${oldVoiceChannelId}:`,
            error.message
        );
    }

    if (isDBConnected()) {
        try {
            await require("../utils/playbackRecovery").persistPlayer(
                ownerClient,
                player
            );
        } catch (error) {
            console.error(
                `[euphire] Failed to save playback after moving session ${ownedSession.voiceChannelId}:`,
                error.message
            );
        }
    }
}

module.exports = {
    aliases: ["come here", "summon"],
    data: new SlashCommandBuilder()
        .setName("join")
        .setDescription("Make the bot join your voice channel"),

    async execute(interaction, client) {
        const member = interaction.member;

        if (!member.voice?.channel) {
            return interaction.reply({
                content: "❌ You need to be in a voice channel!",
                flags: MessageFlags.Ephemeral,
            });
        }

        const voiceChannelId = member.voice.channel.id;
        const guildId = interaction.guild.id;

        // Check all Euphie clients so the response is consistent regardless of bot routing.
        for (const c of coordinator.getAllClients()) {
            const targetGuild = c.guilds?.cache?.get(guildId) || interaction.guild;
            const occupied = getOccupiedVoiceChannel(targetGuild, c);
            if (occupied?.id === voiceChannelId) {
                return interaction.reply({
                    embeds: [createAlreadyHereEmbed()],
                    flags: MessageFlags.Ephemeral,
                });
            }
        }

        const existingOwner = coordinator.resolveSessionOwner(
            voiceChannelId,
            interaction.guild
        );
        if (existingOwner) {
            return interaction.reply({
                embeds: [createAlreadyHereEmbed()],
                flags: MessageFlags.Ephemeral,
            });
        }

        const ownedSession = coordinator.getUserSessionInGuild(
            interaction.user.id,
            guildId,
            voiceChannelId
        );
        if (ownedSession) {
            await interaction.deferReply({ flags: MessageFlags.Ephemeral });
            try {
                await moveOwnedSession(interaction, ownedSession);
                return interaction.editReply({
                    embeds: [createSummonedEmbed()],
                });
            } catch (error) {
                console.error("[euphire] Failed to move owned session:", error);
                return interaction.editReply({
                    content:
                        error.code === "VOICE_CHANNEL_PERMISSION_MISSING"
                            ? error.message
                            : "❌ Could not move your existing Euphie session. Your current session has been left unchanged.",
                });
            }
        }

        // Determine which bot to use:
        let assignedClient = client;
        if (!coordinator.isBotAvailable(client.botId, guildId)) {
            // This bot is not available in THIS guild (e.g. busy in another VC in this server).
            // Try to find another bot in this guild that IS available!
            const availableBotId = coordinator.getAvailableBotInGuild(guildId);
            if (availableBotId) {
                assignedClient = coordinator.getClient(availableBotId);
            } else {
                return interaction.reply({
                    ...buildNoBotsAvailablePayload(),
                    flags: MessageFlags.Ephemeral,
                });
            }
        }

        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        const guildData = getGuildData(guildId);

        try {
            // Reserve and mark THIS specific bot active in coordinator for this voice channel
            const reserved = await coordinator.reserveSpecificBot(
                voiceChannelId,
                interaction.user.id,
                assignedClient.botId,
                guildId,
                true
            );
            if (!reserved) {
                return interaction.editReply({
                    embeds: [createAlreadyHereEmbed()],
                });
            }
            await coordinator.markBotActive(assignedClient.botId, voiceChannelId);
            coordinator.setSessionChannel(voiceChannelId, interaction.channel.id);
            coordinator.setSessionDJ(voiceChannelId, interaction.user.id);

            const player = await ensurePlayer(assignedClient, {
                guildId: guildId,
                voiceChannelId: voiceChannelId,
                voiceChannelObject: member.voice.channel,
                textChannelId: interaction.channel.id,
                volume: guildData.volume,
                requesterId: interaction.user.id,
            });
            player.assignedTextChannel = interaction.channel.id;
            guildData.cannotSendPlayer = false;
            guildData.djOwnerId = interaction.user.id;
            await saveGuildData(guildId, guildData);

            // If nothing is playing and queue is empty, start 3-minute idle timeout
            if (!player.playing && (!player.queue || player.queue.length === 0)) {
                const { setPlayerIdleTimeout } = require("../utils/playback");
                setPlayerIdleTimeout(assignedClient, player, guildData, "idle");
            }

            const embed = createSummonedEmbed();

            await interaction.editReply({
                embeds: [embed],
            });
        } catch (error) {
            console.error("[euphire] Join error:", error);
            await coordinator.releaseBot(voiceChannelId, assignedClient.botId);
            return interaction.editReply({
                content:
                    error.code === "VOICE_CHANNEL_PERMISSION_MISSING"
                        ? error.message
                        : "❌ Could not join your voice channel.",
            });
        }
    },
};
