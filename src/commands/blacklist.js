const {
    SlashCommandBuilder,
    EmbedBuilder,
} = require("discord.js");
const { getGuildData, saveGuildData } = require("../utils/mongoGuildData");
const { getSettingsByScope } = require("../utils/sessionSettings");
const { isServerAdmin } = require("../utils/permissions");

const TYPES = {
    title: "blacklistedTitles",
    author: "blacklistedAuthors",
};

function getValue(interaction) {
    return (
        interaction.options?.getString?.("value") ||
        (interaction.args || []).join(" ").trim()
    );
}

function createCommand(name, description, aliases, execute) {
    const data = new SlashCommandBuilder()
        .setName(name)
        .setDescription(description);
    if (name.startsWith("blacklist-") || name.startsWith("unblacklist-")) {
        data.addStringOption((option) =>
            option
                .setName("value")
                .setDescription("Title or author to add or remove")
                .setRequired(true)
        );
    }

    return {
        data,
        aliases,
        async execute(interaction) {
            if (interaction.guild && !isServerAdmin(interaction.member)) {
                return interaction.reply({
                    content: "Only a server administrator can change the blacklist.",
                });
            }
            return execute(interaction);
        },
    };
}

async function updateBlacklist(interaction, type, remove) {
    const value = getValue(interaction);
    if (!value) {
        return interaction.reply({
            content: `Usage: \`e!${remove ? "unblacklist" : "blacklist"} ${type} <${type}>\``,
        });
    }
    const guildData = getGuildData(interaction.guild?.id);
    const settings = getSettingsByScope(guildData);
    const listKey = TYPES[type];
    const current = Array.isArray(settings.server[listKey])
        ? settings.server[listKey]
        : [];
    const normalized = value.toLocaleLowerCase();
    const next = remove
        ? current.filter((entry) => entry.toLocaleLowerCase() !== normalized)
        : current.some((entry) => entry.toLocaleLowerCase() === normalized)
          ? current
          : [...current, value];
    settings.server[listKey] = next;
    await saveGuildData(interaction.guild?.id, guildData);
    return interaction.reply({
        content: remove
            ? `Removed ${type} blacklist entry \`${value}\`.`
            : `Added ${type} blacklist entry \`${value}\`.`,
    });
}

async function listBlacklist(interaction, type) {
    const guildData = getGuildData(interaction.guild?.id);
    const settings = getSettingsByScope(guildData);
    const list = settings.server[TYPES[type]] || [];
    const embed = new EmbedBuilder()
        .setColor(0x2b2d31)
        .setTitle(`Blacklisted ${type}s`)
        .setDescription(
            list.length
                ? list.map((entry) => `• ${entry}`).join("\n").slice(0, 4000)
                : `No ${type} blacklist entries are configured.`
        );
    return interaction.reply({ embeds: [embed] });
}

module.exports = {
    commands: [
        createCommand(
            "blacklist-title",
            "Blacklist tracks by title",
            ["blacklist title", "blacklisttitle"],
            (interaction) => updateBlacklist(interaction, "title", false)
        ),
        createCommand(
            "blacklist-author",
            "Blacklist tracks by author",
            ["blacklist author", "blacklistauthor"],
            (interaction) => updateBlacklist(interaction, "author", false)
        ),
        createCommand(
            "unblacklist-title",
            "Remove a title blacklist",
            ["unblacklist title", "unblacklisttitle"],
            (interaction) => updateBlacklist(interaction, "title", true)
        ),
        createCommand(
            "unblacklist-author",
            "Remove an author blacklist",
            ["unblacklist author", "unblacklistauthor"],
            (interaction) => updateBlacklist(interaction, "author", true)
        ),
        createCommand(
            "blacklisted-titles",
            "View blacklisted titles",
            ["blacklisted titles", "blacklisted title"],
            (interaction) => listBlacklist(interaction, "title")
        ),
        createCommand(
            "blacklisted-authors",
            "View blacklisted authors",
            ["blacklisted authors", "blacklisted author"],
            (interaction) => listBlacklist(interaction, "author")
        ),
    ],
};
