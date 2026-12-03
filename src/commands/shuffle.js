const { SlashCommandBuilder, EmbedBuilder, MessageFlags } = require("discord.js");
const { requireMusicAction, getMusicDenial } = require("../utils/permissions");
const { persistPlayer } = require("../utils/playbackRecovery");
const {
    addPlaybackSlashOptions,
    readPlaybackArguments,
} = require("../utils/playbackOptions");

const SHUFFLE_OPTIONS = ["restart", "keep-position", "upcoming"];

module.exports = {
    aliases: ["mix", "shuffle queue", "shufflequeue"],
    data: addPlaybackSlashOptions(
        new SlashCommandBuilder()
            .setName("shuffle")
            .setDescription("Shuffle the current queue"),
        SHUFFLE_OPTIONS
    ),

    async execute(interaction, client) {
        const parsed = readPlaybackArguments(
            interaction,
            SHUFFLE_OPTIONS,
            null
        );
        if (parsed.error) {
            return interaction.reply({
                content: parsed.error,
                flags: MessageFlags.Ephemeral,
            });
        }
        const selectedModes = SHUFFLE_OPTIONS.filter(
            (option) => parsed.options[option]
        );
        if (selectedModes.length > 1) {
            return interaction.reply({
                content: "Use only one of `--restart`, `--keep-position`, or `--upcoming`.",
                flags: MessageFlags.Ephemeral,
            });
        }

        const player = await requireMusicAction(interaction, client, "shuffle");
        if (!player) return;

        // Check if queue has tracks to shuffle
        if (!player.queue || player.queue.length === 0) {
            const embed = new EmbedBuilder()
                .setColor(0xED4245)
                .setDescription("The queue is empty, nothing to shuffle.");
            return interaction.reply({
                embeds: [embed],
                flags: MessageFlags.Ephemeral,
            });
        }

        // Shuffle queue
        player.queue.shuffle();
        if (parsed.options.restart && player.current) {
            player.stop();
        }
        await persistPlayer(client, player);

        const embed = new EmbedBuilder()
            .setColor(0x00FF00)
            .setDescription(
                parsed.options.restart
                    ? "The queue has been shuffled and playback restarted with the next track."
                    : parsed.options["keep-position"]
                      ? "The queue has been shuffled while keeping the current track position."
                      : parsed.options.upcoming
                        ? "The upcoming tracks have been shuffled."
                        : "The queue has been shuffled"
            );

        return interaction.reply({ embeds: [embed] });
    },
};
