const { SlashCommandBuilder, EmbedBuilder, MessageFlags } = require("discord.js");
const { requireMusicAction } = require("../utils/permissions");
const { applyEightD, disableEightD } = require("../utils/audioFilters");

function getArguments(interaction) {
    if (interaction.message) {
        const args = (interaction.args || []).filter(
            (argument) => String(argument).toLowerCase() !== "--add"
        );
        return {
            speed: args.join(" ").trim(),
            add: (interaction.args || []).some(
                (argument) => String(argument).toLowerCase() === "--add"
            ),
        };
    }

    return {
        speed: interaction.options?.getString("speed") || "",
        add: interaction.options?.getBoolean("add") === true,
    };
}

function replyError(interaction, description) {
    const embed = new EmbedBuilder()
        .setColor(0xed4245)
        .setDescription(description);
    return interaction.reply({
        embeds: [embed],
        flags: MessageFlags.Ephemeral,
    });
}

function createSuccessEmbed(value) {
    return new EmbedBuilder()
        .setColor(0x00ff00)
        .setDescription(
            `8d has been set to **${value}**\n***It may take a few seconds before it takes effect***`
        );
}

module.exports = {
    aliases: ["eightd", "8d audio"],
    data: new SlashCommandBuilder()
        .setName("8d")
        .setDescription("Apply an 8D rotation effect")
        .addStringOption((option) =>
            option
                .setName("speed")
                .setDescription("Rotation speed from 1.0 to 10.0, or off")
                .setRequired(false)
        )
        .addBooleanOption((option) =>
            option
                .setName("add")
                .setDescription("Keep previously enabled audio filters")
                .setRequired(false)
        ),

    async execute(interaction, client) {
        const player = await requireMusicAction(interaction, client, "filter");
        if (!player) return;
        if (!player.current) {
            return replyError(interaction, "There is no track playing.");
        }

        const { speed: rawSpeed, add } = getArguments(interaction);
        const speedText = rawSpeed || "2.5";
        if (speedText.toLowerCase() === "off") {
            try {
                await disableEightD(player);
            } catch (error) {
                console.error("[euphire] Failed to disable 8D audio:", error);
                return replyError(
                    interaction,
                    "Could not disable 8D audio on the current Lavalink node."
                );
            }
            return interaction.reply({
                embeds: [createSuccessEmbed("disabled")],
            });
        }

        const speed = Number(speedText);
        if (!Number.isFinite(speed) || speed < 1 || speed > 10) {
            return replyError(
                interaction,
                `${rawSpeed || speedText} is not a valid 8d speed\n\n**Available speed**\n\`1.0-10.0\`\n\`off\``
            );
        }

        try {
            await applyEightD(player, speed, add);
        } catch (error) {
            console.error("[euphire] Failed to apply 8D audio:", error);
            return replyError(
                interaction,
                "Could not apply 8D audio on the current Lavalink node."
            );
        }

        return interaction.reply({
            embeds: [createSuccessEmbed(speed.toFixed(1))],
        });
    },
};
