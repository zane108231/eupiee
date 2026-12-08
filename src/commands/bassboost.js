const { SlashCommandBuilder, EmbedBuilder, MessageFlags } = require("discord.js");
const { requireMusicAction } = require("../utils/permissions");
const {
    BASS_BOOST_LEVELS,
    applyBassBoost,
} = require("../utils/audioFilters");

const LEVEL_NAMES = Object.keys(BASS_BOOST_LEVELS);

function getArguments(interaction) {
    if (interaction.message) {
        const args = (interaction.args || []).filter(
            (argument) => String(argument).toLowerCase() !== "--add"
        );
        return {
            level: args.join(" ").trim().toLowerCase() || "default",
            add: (interaction.args || []).some(
                (argument) => String(argument).toLowerCase() === "--add"
            ),
        };
    }

    return {
        level:
            interaction.options?.getString("level")?.toLowerCase() ||
            "default",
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

module.exports = {
    aliases: ["bass boost", "bb"],
    data: new SlashCommandBuilder()
        .setName("bassboost")
        .setDescription("Set the bass boost level")
        .addStringOption((option) =>
            option
                .setName("level")
                .setDescription("Bass boost strength")
                .setRequired(false)
                .addChoices(
                    ...LEVEL_NAMES.map((level) => ({
                        name: level,
                        value: level,
                    }))
                )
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

        const { level, add } = getArguments(interaction);
        if (!LEVEL_NAMES.includes(level)) {
            return replyError(
                interaction,
                `${level} is not a valid bass boost level\n\n**Available levels**\n${LEVEL_NAMES.map((name) => `\`${name}\``).join("\n")}`
            );
        }

        try {
            await applyBassBoost(player, level, add);
        } catch (error) {
            console.error("[euphire] Failed to apply bass boost:", error);
            return replyError(
                interaction,
                "Could not apply bass boost on the current Lavalink node."
            );
        }

        return interaction.reply({
            embeds: [
                new EmbedBuilder()
                    .setColor(0x00ff00)
                    .setDescription(
                        `Bass boost has been set to ${level}\nIt may take a few seconds before it takes effect`
                    ),
            ],
        });
    },
};
