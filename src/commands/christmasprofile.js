const {
    EmbedBuilder,
    MessageFlags,
    SlashCommandBuilder,
} = require("discord.js");
const { isDeveloper } = require("../utils/developerAccess");
const {
    getChristmasProfileEnabled,
    setChristmasProfileEnabled,
} = require("../utils/profileCardTheme");

module.exports = {
    primaryOnly: true,
    slashOnly: true,
    data: new SlashCommandBuilder()
        .setName("christmasprofile")
        .setDescription("Toggle the seasonal profile-card design (developer only)")
        .addStringOption((option) =>
            option
                .setName("state")
                .setDescription("Enable, disable, or check the seasonal design")
                .setRequired(true)
                .addChoices(
                    { name: "Enable", value: "enable" },
                    { name: "Disable", value: "disable" },
                    { name: "Status", value: "status" }
                )
        ),

    async execute(interaction) {
        if (!isDeveloper(interaction.user?.id)) {
            return interaction.reply({
                content: "Only a configured Euphie developer can use this command.",
                flags: MessageFlags.Ephemeral,
            });
        }

        const action = interaction.options.getString("state", true);
        const enabled =
            action === "status"
                ? await getChristmasProfileEnabled()
                : await setChristmasProfileEnabled(
                      action === "enable",
                      interaction.user.id
                  );
        const state = enabled ? "ENABLED" : "DISABLED";
        const embed = new EmbedBuilder()
            .setColor(0x2b2d31)
            .setTitle("Profile-card seasonal design")
            .setDescription(
                action === "status"
                    ? `Christmas design is **${state}** for all Euphie bots.`
                    : `Christmas design is now **${state}** for all Euphie bots.`
            )
            .setFooter({
                text: "The setting is saved and applies to newly generated profile cards.",
            });

        return interaction.reply({
            embeds: [embed],
            flags: MessageFlags.Ephemeral,
            allowedMentions: { parse: [] },
        });
    },
};
