const { SlashCommandBuilder, MessageFlags, ContainerBuilder, TextDisplayBuilder } = require("discord.js");
const { formatDuration } = require("../utils/components");
const { requireMusicAction } = require("../utils/permissions");
const { markPlayerPositionUpdated } = require("../utils/playback");
const { parseTimeToMs } = require("../utils/playbackOptions");

module.exports = {
    aliases: ["rewind", "windto", "wind"],
    data: new SlashCommandBuilder()
        .setName("seek")
        .setDescription("Seek to a specific position in the track")
        .addStringOption((opt) =>
            opt
                .setName("time")
                .setDescription("Time to seek to (e.g. 30s, 1:30, or 1m 10s)")
                .setRequired(true)
        ),

    async execute(interaction, client) {
        const player = await requireMusicAction(interaction, client, "seek");
        if (!player) return;
        if (!player.current) {
            return interaction.reply({
                content: "❌ Nothing is playing right now.",
                flags: MessageFlags.Ephemeral,
            });
        }

        const timeStr = interaction.options.getString("time");
        if (!timeStr) {
            return interaction.reply({
                content: "❌ Usage: `!seek <time>` — e.g. `!seek 1:30` or `!seek 90`",
                flags: MessageFlags.Ephemeral,
            });
        }
        let ms = 0;

        ms = parseTimeToMs(timeStr);

        if (ms === null || !Number.isFinite(ms) || ms < 0) {
            return interaction.reply({
                content: "❌ Invalid time format. Use `30s`, `1:30`, or `1m 10s`.",
                flags: MessageFlags.Ephemeral,
            });
        }

        if (ms > player.current.info.length) {
            return interaction.reply({
                content: `❌ Can't seek past track duration (${formatDuration(player.current.info.length)}).`,
                flags: MessageFlags.Ephemeral,
            });
        }

        await player.seek(ms);
        markPlayerPositionUpdated(player, ms);

        const container = new ContainerBuilder();
        container.addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
                "### ⏩ Seeked\n\n" +
                "**Position**\n" +
                `-# ${formatDuration(ms)} / ${formatDuration(player.current.info.length)}\n\n` +
                "**Track**\n" +
                `-# ${player.current.info.title}`
            )
        );
        await interaction.reply({
            components: [container],
            flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2,
        });
    },
};
