const { SlashCommandBuilder, EmbedBuilder } = require("discord.js");
const profileCommand = require("./profile");
const { isServerAdmin } = require("../utils/permissions");
const { getGuildData, saveGuildData } = require("../utils/mongoGuildData");
const {
    DEFAULT_SESSION_SETTINGS,
    getEffectiveSessionSettings,
    getSettingsByScope,
} = require("../utils/sessionSettings");
const coordinator = require("../utils/mongoCoordinator");

const SETTING_COMMANDS = [
    ["max track length", "maxTrackLength", "duration"],
    ["min track length", "minTrackLength", "duration"],
    ["vote skip percentage", "voteSkipPercentage", "percentage"],
    ["vote skip", "voteSkipEnabled", "boolean"],
    ["max playlist length", "maxPlaylistLength", "duration"],
    ["max playlist tracks", "maxPlaylistTracks", "number"],
    ["max user tracks length", "maxUserTracksLength", "duration"],
    ["max user tracks", "maxUserTracks", "number"],
    ["default remove after played", "defaultRemoveAfterPlayed", "boolean"],
    ["default shuffle repeat", "defaultShuffleRepeat", "boolean"],
    ["default select random", "defaultSelectRandom", "boolean"],
    ["default repeat queue", "defaultRepeatQueue", "boolean"],
    ["default autoplay", "defaultAutoplay", "boolean"],
    ["default volume", "defaultVolume", "number"],
    ["search type", "searchType", "searchType"],
    ["text announce auto delete", "textAnnounceAutoDelete", "boolean"],
    ["text announce extended", "textAnnounceExtended", "boolean"],
    ["text announce", "textAnnounce", "boolean"],
    ["stage announce template", "stageAnnounceTemplate", "template"],
    ["stage announce", "stageAnnounce", "boolean"],
    ["voice status announce default status", "voiceStatusDefault", "template"],
    ["voice status announce template", "voiceStatusAnnounceTemplate", "template"],
    ["voice status announce", "voiceStatusAnnounce", "boolean"],
    ["voice announce", "voiceAnnounce", "boolean"],
];

const ANNOUNCEMENT_SETTING_KEYS = new Set([
    "textAnnounceAutoDelete",
    "textAnnounceExtended",
    "textAnnounce",
    "stageAnnounceTemplate",
    "stageAnnounce",
    "voiceStatusDefault",
    "voiceStatusAnnounceTemplate",
    "voiceStatusAnnounce",
    "voiceAnnounce",
]);

const SETTING_ALIASES = new Map([
    ["toggle text announce", "text announce"],
    ["text announce toggle", "text announce"],
    ["toggle textannounce", "text announce"],
    ["textannounce toggle", "text announce"],
    ["text announce set", "text announce"],
    ["set textannounce", "text announce"],
    ["textannounce set", "text announce"],
    ["toggle text announce auto delete", "text announce auto delete"],
    ["text announce auto delete toggle", "text announce auto delete"],
    ["text announce auto delete set", "text announce auto delete"],
    ["toggle textannounceautodelete", "text announce auto delete"],
    ["textannounceautodelete toggle", "text announce auto delete"],
    ["set textannounceautodelete", "text announce auto delete"],
    ["textannounceautodelete set", "text announce auto delete"],
    ["toggle text announce extended", "text announce extended"],
    ["text announce extended toggle", "text announce extended"],
    ["toggle textannounceextended", "text announce extended"],
    ["textannounceextended toggle", "text announce extended"],
    ["text announce extended set", "text announce extended"],
    ["set textannounceextended", "text announce extended"],
    ["textannounceextended set", "text announce extended"],
    ["toggle stage announce", "stage announce"],
    ["stage announce toggle", "stage announce"],
    ["toggle stageannounce", "stage announce"],
    ["stageannounce toggle", "stage announce"],
    ["stageannounce set", "stage announce"],
    ["set stageannounce", "stage announce"],
    ["stage announce set", "stage announce"],
    ["stage announce template set", "stage announce template"],
    ["set stageannouncetemplate", "stage announce template"],
    ["stageannouncetemplate set", "stage announce template"],
    ["toggle voice status announce", "voice status announce"],
    ["voice status announce toggle", "voice status announce"],
    ["voice status", "voice status announce"],
    ["toggle voicestatusannounce", "voice status announce"],
    ["voicestatusannounce toggle", "voice status announce"],
    ["voice status announce set", "voice status announce"],
    ["set voicestatusannounce", "voice status announce"],
    ["voicestatusannounce set", "voice status announce"],
    ["voice status announce template set", "voice status announce template"],
    ["set voicestatusannouncetemplate", "voice status announce template"],
    ["voicestatusannouncetemplate set", "voice status announce template"],
    [
        "voice status announce default status set",
        "voice status announce default status",
    ],
    [
        "set voicestatusannouncedefaultstatus",
        "voice status announce default status",
    ],
    [
        "voicestatusannouncedefaultstatus set",
        "voice status announce default status",
    ],
    ["toggle voice announce", "voice announce"],
    ["voice announce toggle", "voice announce"],
    ["toggle voiceannounce", "voice announce"],
    ["voiceannounce toggle", "voice announce"],
    ["voice announce set", "voice announce"],
    ["set voiceannounce", "voice announce"],
    ["voiceannounce set", "voice announce"],
]);

const SETTING_ALIAS_NAMES = [...SETTING_ALIASES.keys()];

function parseDuration(value) {
    const input = value.trim().toLowerCase();
    const clock = input.match(/^(\d+):([0-5]?\d)(?::([0-5]?\d))?$/);
    if (clock) {
        const hours = clock[3] === undefined ? 0 : Number(clock[1]);
        const minutes = clock[3] === undefined ? Number(clock[1]) : Number(clock[2]);
        const seconds = clock[3] === undefined ? Number(clock[2]) : Number(clock[3]);
        return (hours * 3600 + minutes * 60 + seconds) * 1000;
    }

    const tokens = [...input.matchAll(/(\d+)\s*(h|hr|hrs|m|min|mins|s|sec|secs)\b/g)];
    if (!tokens.length || tokens.map((match) => match[0]).join("").replace(/\s/g, "") !== input.replace(/\s/g, "")) {
        return null;
    }
    return tokens.reduce((total, match) => {
        const unit = match[2][0];
        const multiplier = unit === "h" ? 3600000 : unit === "m" ? 60000 : 1000;
        return total + Number(match[1]) * multiplier;
    }, 0);
}

function parseSettingValue(type, input, defaultValue, key) {
    const value = input.trim();
    if (!value) return null;
    if (value.toLowerCase() === "default") {
        return { value: defaultValue, isDefault: true };
    }
    if (type === "boolean") {
        const normalized = value.toLowerCase();
        if (["enable", "enabled", "true", "on", "yes"].includes(normalized)) {
            return { value: true };
        }
        if (["disable", "disabled", "false", "off", "no"].includes(normalized)) {
            return { value: false };
        }
        return null;
    }
    if (type === "duration") {
        const duration = parseDuration(value);
        return duration !== null && duration > 0
            ? { value: duration }
            : null;
    }
    if (type === "percentage") {
        const parsed = Number(value.replace(/%$/, ""));
        const normalized = value.endsWith("%") ? parsed : parsed <= 1 ? parsed * 100 : parsed;
        return Number.isFinite(normalized) && normalized > 0 && normalized <= 100
            ? { value: normalized }
            : null;
    }
    if (type === "number") {
        const parsed = Number(value);
        const minimum = key === "defaultVolume" ? 0 : 1;
        const maximum = key === "defaultVolume" ? 200 : Infinity;
        return Number.isInteger(parsed) && parsed >= minimum && parsed <= maximum
            ? { value: parsed }
            : null;
    }
    if (type === "searchType") {
        const normalized = value.toLowerCase();
        return ["spotify", "soundcloud"].includes(normalized)
            ? { value: normalized }
            : null;
    }
    if (type === "template") {
        return value.length <= 500 ? { value } : null;
    }
    return null;
}

function parseScope(args, defaultScope = "server") {
    const flags = new Set(["--server", "--session", "--self"]);
    const scope = args.find((arg) => flags.has(arg.toLowerCase()))?.slice(2) || defaultScope;
    return {
        scope,
        args: args.filter((arg) => !flags.has(arg.toLowerCase())),
    };
}

function getDefaultScope(interaction) {
    const voiceChannelId = interaction.member?.voice?.channel?.id;
    if (voiceChannelId) return "session";
    return "self";
}

async function canChangeScope(interaction, scope) {
    if (scope === "self") return true;
    if (scope === "server") {
        return Boolean(interaction.guild) && isServerAdmin(interaction.member);
    }
    const voiceChannelId = interaction.member?.voice?.channel?.id;
    if (!voiceChannelId) return false;
    const ownerId = coordinator.getSessionDJ(voiceChannelId);
    return (
        !ownerId ||
        ownerId === interaction.user.id ||
        isServerAdmin(interaction.member)
    );
}

function replyToSetting(interaction, key, content, color) {
    if (!ANNOUNCEMENT_SETTING_KEYS.has(key)) {
        return interaction.reply({ content });
    }

    return interaction.reply({
        embeds: [
            new EmbedBuilder()
                .setColor(color)
                .setDescription(content),
        ],
    });
}

function replyInvalidBoolean(interaction) {
    return interaction.reply({
        embeds: [
            new EmbedBuilder()
                .setColor(0xed4245)
                .setDescription(
                    "Invalid boolean value, please give one of the following values `on`, `off`, `enable`, `disable`, `true` or `false`"
                ),
        ],
    });
}

module.exports = {
    aliases: SETTING_ALIAS_NAMES,
    data: new SlashCommandBuilder()
        .setName("set")
        .setDescription("Configuration and profile customization commands"),

    async execute(interaction, client) {
        const rawArgs = interaction.args || [];
        const aliasTarget = SETTING_ALIASES.get(
            String(interaction.matchedAlias || "").toLowerCase()
        );
        const settingArgs = aliasTarget
            ? [...aliasTarget.split(" "), ...rawArgs]
            : rawArgs;
        const target = (settingArgs[0] || "").toLowerCase();

        // Forward e!set profile ... to profile command
        if (target === "profile") {
            interaction.args = settingArgs.slice(1);
            return await profileCommand.execute(interaction, client);
        }

        // Forward e!set background ... to profile set background
        if (target === "background" || target === "bg") {
            return await profileCommand.handleSetBackground(interaction, client, settingArgs.slice(1));
        }

        const normalizedArgs = settingArgs.map((arg) => arg.toLowerCase());
        const matched = SETTING_COMMANDS
            .slice()
            .sort((left, right) => right[0].split(" ").length - left[0].split(" ").length)
            .find(([phrase]) =>
                normalizedArgs.join(" ").startsWith(`${phrase} `) ||
                normalizedArgs.join(" ") === phrase
            );
        if (matched) {
            const [phrase, key, type] = matched;
            const remainder = settingArgs
                .slice(phrase.split(" ").length)
                .join(" ")
                .trim();
            const { scope, args } = parseScope(
                remainder.split(/\s+/).filter(Boolean),
                getDefaultScope(interaction)
            );
            const rawValue = args.join(" ");
            if (!(await canChangeScope(interaction, scope))) {
                return replyToSetting(
                    interaction,
                    key,
                    scope === "session"
                        ? "Only the current session owner or a server administrator can change session settings."
                        : "Only a server administrator can change server settings. Use `--self` to change your personal setting.",
                    0xed4245
                );
            }
            const voiceChannelId = interaction.member?.voice?.channel?.id;

            const defaultValue = DEFAULT_SESSION_SETTINGS[key];
            const parsed = parseSettingValue(type, rawValue, defaultValue, key);
            if (!parsed) {
                if (type === "boolean") {
                    return replyInvalidBoolean(interaction);
                }
                if (
                    key === "stageAnnounceTemplate" ||
                    key === "voiceStatusAnnounceTemplate"
                ) {
                    return interaction.reply({
                        content: `Usage: set ${phrase} <template>`,
                    });
                }
                return replyToSetting(
                    interaction,
                    key,
                    `Invalid value for \`set ${phrase}\`. Use \`default\` to restore the default value.`,
                    0xed4245
                );
            }
            const guildData = getGuildData(interaction.guild?.id);
            const scopes = getSettingsByScope(guildData);
            const settings = scope === "self"
                ? (scopes.self[interaction.user.id] ||= {})
                : scope === "session"
                  ? (scopes.session[voiceChannelId] ||= {})
                  : scopes.server;
            if (parsed.isDefault) {
                delete settings[key];
                if (!Object.keys(settings).length) {
                    if (scope === "self") delete scopes.self[interaction.user.id];
                    if (scope === "session") delete scopes.session[voiceChannelId];
                }
            } else {
                settings[key] = parsed.value;
            }
            await saveGuildData(interaction.guild?.id, guildData);
            if (
                ANNOUNCEMENT_SETTING_KEYS.has(key) &&
                voiceChannelId
            ) {
                for (const activeClient of coordinator.getAllClients()) {
                    const player = activeClient.riffy?.players?.get(
                        interaction.guild?.id
                    );
                    if (player?.voiceChannel !== voiceChannelId) continue;

                    await require("../handlers/playerHandler").updateVoiceStatus(
                        activeClient,
                        player,
                        player.playing ? player.current : null,
                        getEffectiveSessionSettings(
                            guildData,
                            coordinator.getSessionDJ(voiceChannelId),
                            voiceChannelId
                        )
                    );
                    break;
                }
            }
            const successMessage =
                key === "voiceStatusAnnounce" &&
                parsed.value === true &&
                !parsed.isDefault
                    ? "I will now update the voice channel status to the title of the currently playing track"
                    : parsed.isDefault
                      ? `Reset \`${phrase}\` to its default value for ${scope}.`
                      : `Updated \`${phrase}\` for ${scope}.`;
            return replyToSetting(
                interaction,
                key,
                successMessage,
                0x00ff00
            );
        }

        return await interaction.reply({
            content: "Usage:\n• `e!profile set background <image url | default | avatar | color>`\n• `e!set profile background <image url | default | avatar | color>`\n• `e!profile set color <hex>`",
        });
    },
};
