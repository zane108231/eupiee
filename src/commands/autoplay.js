const { SlashCommandBuilder, EmbedBuilder } = require("discord.js");
const { requireMusicAction } = require("../utils/permissions");
const { persistPlayer } = require("../utils/playbackRecovery");
const { getGuildData } = require("../utils/mongoGuildData");
const { startAutoplayIfIdle } = require("../utils/autoplay");

module.exports = {
    aliases: ["ap", "auto play toggle", "autoplaytoggle"],
    data: new SlashCommandBuilder()
        .setName("autoplay")
        .setDescription("Toggle autoplay mode"),

    async execute(interaction, client) {
        const player = await requireMusicAction(interaction, client, "autoplay");
        if (!player) return;

        player.autoplayEnabled = !player.autoplayEnabled;
        if (player.autoplayEnabled) {
            player.autoplayRequesterId = interaction.user.id;
            await startAutoplayIfIdle(
                client,
                player,
                getGuildData(interaction.guild.id)
            );
        } else {
            delete player.autoplayRequesterId;
        }
        await persistPlayer(client, player);

        const description = player.autoplayEnabled
            ? "Autoplay has been enabled"
            : "Autoplay has been disabled";

        const embed = new EmbedBuilder()
            .setColor(0x00FF00)
            .setDescription(description);

        await interaction.reply({ embeds: [embed] });
    },
};
