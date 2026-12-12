const { SlashCommandBuilder, EmbedBuilder } = require("discord.js");
const { requireMusicAction } = require("../utils/permissions");
const { persistPlayer } = require("../utils/playbackRecovery");
const { getGuildData } = require("../utils/mongoGuildData");
const { startAutoplayIfIdle } = require("../utils/autoplay");
const { ensurePlayer } = require("../utils/playback");
const coordinator = require("../utils/mongoCoordinator");

function isPlayablePlayer(player) {
    return Boolean(
        player &&
            typeof player.play === "function" &&
            typeof player.queue?.add === "function"
    );
}

function getPlaybackClient(interaction, client, player) {
    const needsPlayablePlayer = !isPlayablePlayer(player);
    for (const candidate of coordinator.getAllClients()) {
        const candidatePlayer = candidate.riffy?.players?.get(player?.guildId);
        if (
            candidatePlayer === player ||
            (needsPlayablePlayer &&
                candidatePlayer?.voiceChannel &&
                candidatePlayer.voiceChannel === player?.voiceChannel)
        ) {
            return candidate;
        }
    }

    const voiceChannelId =
        player?.voiceChannel || interaction.member?.voice?.channel?.id;
    const sessionOwner = voiceChannelId
        ? coordinator.resolveSessionOwner(voiceChannelId, interaction.guild)
        : null;
    return coordinator.getClient(sessionOwner) || client;
}

async function ensurePlayablePlayer(interaction, client, player) {
    if (isPlayablePlayer(player)) return player;

    const voiceChannelId = interaction.member?.voice?.channel?.id;
    const guildData = getGuildData(interaction.guild.id);
    return ensurePlayer(client, {
        guildId: interaction.guild.id,
        voiceChannelId,
        voiceChannelObject: interaction.member?.voice?.channel || null,
        textChannelId: interaction.channel?.id || null,
        volume: guildData.volume,
        requesterId: interaction.user.id,
    });
}

module.exports = {
    aliases: ["ap", "auto play toggle", "autoplaytoggle"],
    data: new SlashCommandBuilder()
        .setName("autoplay")
        .setDescription("Toggle autoplay mode"),

    async execute(interaction, client) {
        const player = await requireMusicAction(interaction, client, "autoplay");
        if (!player) return;

        const playbackClient = getPlaybackClient(interaction, client, player);
        const playablePlayer = await ensurePlayablePlayer(
            interaction,
            playbackClient,
            player
        );
        const guildData = getGuildData(interaction.guild.id);

        playablePlayer.autoplayEnabled = !playablePlayer.autoplayEnabled;
        if (playablePlayer.autoplayEnabled) {
            playablePlayer.autoplayRequesterId = interaction.user.id;
        } else {
            delete playablePlayer.autoplayRequesterId;
        }
        await persistPlayer(playbackClient, playablePlayer);

        const description = playablePlayer.autoplayEnabled
            ? "Autoplay has been enabled"
            : "Autoplay has been disabled";

        const embed = new EmbedBuilder()
            .setColor(0x00FF00)
            .setDescription(description);

        await interaction.reply({ embeds: [embed] });

        if (playablePlayer.autoplayEnabled) {
            try {
                await startAutoplayIfIdle(
                    playbackClient,
                    playablePlayer,
                    guildData
                );
            } catch (error) {
                console.error(
                    `[euphire] Failed to start autoplay in guild ${interaction.guild.id}:`,
                    error
                );
            }
        }
    },
};
