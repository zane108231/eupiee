const {
    SlashCommandBuilder,
    EmbedBuilder,
} = require("discord.js");
const { getGuildData, saveGuildData } = require("../utils/mongoGuildData");
const {
    DEFAULT_SESSION_SETTINGS,
    getSessionOverrides,
    getSettingsByScope,
} = require("../utils/sessionSettings");
const { isServerAdmin } = require("../utils/permissions");
const coordinator = require("../utils/mongoCoordinator");

function parseScope(args, defaultScope) {
    const option = args.find((arg) =>
        ["--server", "--session", "--self"].includes(arg.toLowerCase())
    );
    return {
        scope: option ? option.slice(2).toLowerCase() : defaultScope,
        args: args.filter((arg) => arg !== option),
    };
}

function getDefaultScope(interaction) {
    return interaction.member?.voice?.channel?.id ? "session" : "self";
}

function formatSetting(value) {
    if (value === null || value === undefined) return "default";
    if (value === "") return "default (removed)";
    if (typeof value === "boolean") return value ? "enabled" : "disabled";
    if (Array.isArray(value)) return value.length ? value.join(", ") : "none";
    if (typeof value === "number" && value > 1000) {
        return `${Math.floor(value / 1000)} seconds`;
    }
    return String(value);
}

module.exports = {
    aliases: [
        "settings reset",
        "properties reset",
        "reset properties",
        "propertiesreset",
        "resetproperties",
        "reset settings",
        "settingsreset",
        "resetsettings",
    ],
    data: new SlashCommandBuilder()
        .setName("settings")
        .setDescription("View or reset music session settings")
        .addStringOption((option) =>
            option
                .setName("action")
                .setDescription("View settings or reset them")
                .setRequired(false)
        ),

    async execute(interaction) {
        const args = interaction.args || [];
        const { scope, args: remaining } = parseScope(args, getDefaultScope(interaction));
        const action =
            (interaction.options?.getString?.("action") || remaining[0] || "")
                .toLowerCase();
        const guildData = getGuildData(interaction.guild?.id);
        const scopes = getSettingsByScope(guildData);
        const voiceChannelId = interaction.member?.voice?.channel?.id;
        const commandText = String(interaction.message?.content || "");
        const resetAlias =
            /\b(?:settings\s+reset|properties\s+reset|reset\s+properties|propertiesreset|resetproperties|reset\s+settings|settingsreset|resetsettings)\b/i.test(
                commandText
            );

        if (scope === "server" && interaction.guild && !isServerAdmin(interaction.member)) {
            return interaction.reply({
                content: "Only a server administrator can view or reset server settings.",
            });
        }
        if (scope === "session") {
            const ownerId = voiceChannelId
                ? coordinator.getSessionDJ(voiceChannelId)
                : null;
            if (
                !voiceChannelId ||
                (ownerId &&
                    ownerId !== interaction.user.id &&
                    !isServerAdmin(interaction.member))
            ) {
                return interaction.reply({
                    content: "Only the current session owner or a server administrator can view or reset session settings.",
                });
            }
        }

        if (action === "reset" || resetAlias) {
            if (scope === "self") {
                delete scopes.self[interaction.user.id];
            } else if (scope === "session") {
                delete scopes.session[voiceChannelId];
            } else {
                scopes[scope] = {};
            }
            await saveGuildData(interaction.guild?.id, guildData);
            return interaction.reply({
                content: `Reset all ${scope} settings to their defaults.`,
            });
        }

        const values = {
            ...DEFAULT_SESSION_SETTINGS,
            ...scopes.server,
            ...(scope === "server"
                ? {}
                : getSessionOverrides(guildData, voiceChannelId)),
            ...(scope === "self"
                ? scopes.self[interaction.user.id] || {}
                : {}),
        };
        const embed = new EmbedBuilder()
            .setColor(0x2b2d31)
            .setTitle(`${scope[0].toUpperCase()}${scope.slice(1)} Settings`)
            .setDescription(
                Object.entries(values)
                    .map(([key, value]) => `**${key}**: ${formatSetting(value)}`)
                    .join("\n")
                    .slice(0, 4000)
            );
        return interaction.reply({ embeds: [embed] });
    },
};
