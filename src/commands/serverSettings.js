const {
    EmbedBuilder,
    SlashCommandBuilder,
} = require("discord.js");
const { getGuildData, saveGuildData } = require("../utils/mongoGuildData");
const { isServerAdmin } = require("../utils/permissions");
const { getServerSettings } = require("../utils/serverSettings");
const coordinator = require("../utils/mongoCoordinator");
const {
    noticePayload,
    NOTICE_COLOR_ERROR,
} = require("../utils/components");

function getValue(interaction) {
    return (
        interaction.options?.getString?.("value") ||
        (interaction.args || []).join(" ").trim()
    );
}

function createCommand(name, description, aliases, execute) {
    const data = new SlashCommandBuilder()
        .setName(name)
        .setDescription(description)
        .addStringOption((option) =>
            option
                .setName("value")
                .setDescription("Setting value or command name")
                .setRequired(false)
        );
    return {
        data,
        aliases,
        async execute(interaction, client) {
            if (!interaction.guild) {
                return interaction.reply(
                    noticePayload(
                        "This command can only be used in a server.",
                        NOTICE_COLOR_ERROR
                    )
                );
            }
            return execute(interaction, client);
        },
    };
}

function formatDuration(ms) {
    if (ms === Infinity) return "infinite";
    if (!Number.isFinite(ms)) return "default";
    if (ms === 0) return "disabled";
    const units = [
        ["h", 3600000],
        ["m", 60000],
        ["s", 1000],
    ];
    let remaining = ms;
    const parts = [];
    for (const [label, size] of units) {
        const amount = Math.floor(remaining / size);
        if (amount) {
            parts.push(`${amount}${label}`);
            remaining %= size;
        }
    }
    return parts.join(" ") || "0s";
}

function parseDuration(input) {
    const value = input.trim().toLowerCase();
    if (value === "infinite") return Infinity;
    if (value === "default") return null;
    const clock = value.match(/^(\d+):([0-5]?\d)(?::([0-5]?\d))?$/);
    if (clock) {
        const hours = clock[3] === undefined ? 0 : Number(clock[1]);
        const minutes = clock[3] === undefined ? Number(clock[1]) : Number(clock[2]);
        const seconds = clock[3] === undefined ? Number(clock[2]) : Number(clock[3]);
        return (hours * 3600 + minutes * 60 + seconds) * 1000;
    }
    const tokens = [...value.matchAll(/(\d+)\s*(h|m|s)\b/g)];
    if (
        !tokens.length ||
        tokens.map((match) => match[0]).join("").replace(/\s/g, "") !==
            value.replace(/\s/g, "")
    ) {
        return NaN;
    }
    return tokens.reduce((total, match) => {
        const multiplier =
            match[2] === "h" ? 3600000 : match[2] === "m" ? 60000 : 1000;
        return total + Number(match[1]) * multiplier;
    }, 0);
}

function canManageSession(interaction) {
    const voiceChannelId = interaction.member?.voice?.channel?.id;
    if (!voiceChannelId) return false;
    return (
        coordinator.getSessionDJ(voiceChannelId) === interaction.user.id ||
        isServerAdmin(interaction.member)
    );
}

async function saveSettings(interaction, data) {
    await saveGuildData(interaction.guild.id, data);
}

async function changeMode(interaction, key) {
    if (!isServerAdmin(interaction.member)) {
        return interaction.reply(
            noticePayload(
                "Only a server administrator can change server modes.",
                NOTICE_COLOR_ERROR
            )
        );
    }
    const value = getValue(interaction).toLowerCase();
    const allowedModes = {
        sessionMode: ["server", "user"],
        permissionMode: ["user", "server", "combine"],
        propertiesMode: ["user", "server", "combine"],
        propertiesCombineMode: ["prefer user", "prefer server"],
    };
    const allowed = allowedModes[key];
    if (!allowed.includes(value)) {
        return interaction.reply(
            noticePayload(`Choose one of: ${allowed.join(", ")}.`, NOTICE_COLOR_ERROR)
        );
    }
    const data = getGuildData(interaction.guild.id);
    const settings = getServerSettings(data);
    if (
        ["permissionMode", "propertiesMode"].includes(key) &&
        settings.sessionMode !== "server"
    ) {
        return interaction.reply(
            noticePayload(
                "Set the session mode to `server` before changing server permission or properties modes.",
                NOTICE_COLOR_ERROR
            )
        );
    }
    if (
        key === "propertiesCombineMode" &&
        (settings.sessionMode !== "server" ||
            settings.propertiesMode !== "combine")
    ) {
        return interaction.reply(
            noticePayload(
                "Set the session mode to `server` and the properties mode to `combine` first.",
                NOTICE_COLOR_ERROR
            )
        );
    }
    settings[key] = value;
    await saveSettings(interaction, data);
    return interaction.reply(
        noticePayload(`Updated ${key} to \`${value}\`.`)
    );
}

async function changeCommandAvailability(interaction, action) {
    if (!isServerAdmin(interaction.member)) {
        return interaction.reply(
            noticePayload(
                "Only a server administrator can change command availability.",
                NOTICE_COLOR_ERROR
            )
        );
    }
    const data = getGuildData(interaction.guild.id);
    const settings = getServerSettings(data);
    const value = getValue(interaction).toLowerCase();
    let availabilityChange;
    if (action.endsWith("all")) {
        settings.disabledCommands = action === "disable-all" ? ["*"] : [];
        settings.enabledCommands = [];
    } else if (action === "list") {
        const disabled = settings.disabledCommands;
        const embed = new EmbedBuilder()
            .setColor(0x2b2d31)
            .setTitle("Disabled Commands")
            .setDescription(
                disabled.includes("*")
                    ? `All commands are disabled.\nEnabled exceptions: ${settings.enabledCommands.join(", ") || "none"}`
                    : disabled.length
                      ? disabled.map((name) => `• ${name}`).join("\n").slice(0, 4000)
                      : "No commands are disabled."
            );
        return interaction.reply({ embeds: [embed] });
    } else {
        if (!value) {
            return interaction.reply(
                noticePayload(
                    `Usage: \`e!command ${action} <command>\``,
                    NOTICE_COLOR_ERROR
                )
            );
        }
        const canonical = value.replace(/^e!/, "").split(/\s+/)[0];
        const allDisabled = settings.disabledCommands.includes("*");
        let isDisabled;
        if (allDisabled) {
            const enabledOverride = settings.enabledCommands.includes(canonical);
            isDisabled = action === "disable" || (action === "toggle" && enabledOverride);
            settings.enabledCommands = settings.enabledCommands.filter(
                (name) => name !== canonical
            );
            if (!isDisabled) settings.enabledCommands.push(canonical);
        } else {
            const wasDisabled = settings.disabledCommands.includes(canonical);
            isDisabled = action === "disable" || (action === "toggle" && !wasDisabled);
            settings.disabledCommands = settings.disabledCommands.filter(
                (name) => name !== canonical
            );
            if (isDisabled) settings.disabledCommands.push(canonical);
        }
        availabilityChange = {
            command: canonical,
            disabled: isDisabled,
        };
    }
    await saveSettings(interaction, data);
    if (action === "disable-all" || action === "enable-all") {
        return interaction.reply(
            noticePayload(
                action === "disable-all"
                    ? "Disabled all commands except command-management and help commands."
                    : "Enabled all commands."
            )
        );
    }
    return interaction.reply(
        noticePayload(
            `${availabilityChange.disabled ? "Disabled" : "Enabled"} \`${availabilityChange.command}\`.`
        )
    );
}

async function toggleServerSetting(interaction, key, label) {
    if (!isServerAdmin(interaction.member)) {
        return interaction.reply(
            noticePayload(
                "Only a server administrator can change this server setting.",
                NOTICE_COLOR_ERROR
            )
        );
    }
    const data = getGuildData(interaction.guild.id);
    const settings = getServerSettings(data);
    settings[key] = !settings[key];
    await saveSettings(interaction, data);
    return interaction.reply(
        noticePayload(`${label} ${settings[key] ? "enabled" : "disabled"}.`)
    );
}

async function toggleSessionLock(interaction, client) {
    if (!canManageSession(interaction)) {
        return interaction.reply(
            noticePayload(
                "Only the current session owner or a server administrator can lock the session.",
                NOTICE_COLOR_ERROR
            )
        );
    }
    const data = getGuildData(interaction.guild.id);
    const settings = getServerSettings(data);
    settings.sessionLocked = !settings.sessionLocked;
    await saveSettings(interaction, data);
    return interaction.reply(
        noticePayload(
            `The session is now ${settings.sessionLocked ? "locked" : "unlocked"}.`
        )
    );
}

async function toggleTwentyFourSeven(interaction, client) {
    if (!canManageSession(interaction)) {
        return interaction.reply(
            noticePayload(
                "Only the current session owner or a server administrator can change 24/7 mode.",
                NOTICE_COLOR_ERROR
            )
        );
    }
    const voiceChannelId = interaction.member.voice.channel.id;
    if (!coordinator.getSessionOwner(voiceChannelId)) {
        const embed = new EmbedBuilder()
            .setColor(0xed4245)
            .setTitle("24/7 Mode")
            .setDescription("There is no active session in your voice channel.");
        return interaction.reply({ embeds: [embed] });
    }

    const newState = !coordinator.getSessionFlag(voiceChannelId, "twentyFourSeven");
    coordinator.setSessionFlag(voiceChannelId, "twentyFourSeven", newState);

    let player = null;
    let playerClient = client;
    for (const botClient of coordinator.getAllClients()) {
        const candidate = botClient.riffy?.players?.get(interaction.guild.id);
        if (candidate && candidate.voiceChannel === voiceChannelId) {
            player = candidate;
            playerClient = botClient;
            break;
        }
    }
    const data = getGuildData(interaction.guild.id);
    if (newState && player) {
        require("../utils/playback").clearPlayerIdleTimeout(player, data);
    } else if (
        !newState &&
        player &&
        !player.playing &&
        !player.paused &&
        !player.queue?.length
    ) {
        await require("../utils/playback").setPlayerIdleTimeout(
            playerClient,
            player,
            data,
            "idle"
        );
    }

    const embed = new EmbedBuilder()
        .setColor(newState ? 0x57f287 : 0xed4245)
        .setTitle(`24/7 Mode ${newState ? "Enabled" : "Disabled"}`)
        .setDescription(
            newState
                ? "Active for this session — I'll stay in the voice channel even when the queue is empty."
                : "Inactive for this session — I'll leave when the queue is empty."
        );
    return interaction.reply({ embeds: [embed] });
}

async function setTimeoutValue(interaction) {
    if (!isServerAdmin(interaction.member)) {
        return interaction.reply(
            noticePayload(
                "Only a server administrator can change session timeouts.",
                NOTICE_COLOR_ERROR
            )
        );
    }
    const [type, ...durationTokens] = getValue(interaction).split(/\s+/);
    const key = String(type || "").toLowerCase();
    if (!["playing", "listeners", "pause"].includes(key)) {
        return interaction.reply(
            noticePayload(
                "Usage: `e!timeout set <playing|listeners|pause> <duration|default|infinite>`",
                NOTICE_COLOR_ERROR
            )
        );
    }
    const raw = durationTokens.join(" ");
    const duration = parseDuration(raw);
    if (Number.isNaN(duration) || (!raw && duration !== null) || duration < 0) {
        return interaction.reply(
            noticePayload(
                "Provide a duration such as `5m`, `03:00`, `default`, or `infinite`.",
                NOTICE_COLOR_ERROR
            )
        );
    }
    const data = getGuildData(interaction.guild.id);
    const settings = getServerSettings(data);
    const defaults = { playing: 180000, listeners: 180000, pause: 1200000 };
    settings.timeouts[key] = duration === null ? defaults[key] : duration;
    await saveSettings(interaction, data);
    for (const client of coordinator.getAllClients()) {
        const player = client.riffy?.players?.get(interaction.guild.id);
        if (!player) continue;
        if (key === "pause" && player.paused) {
            require("../utils/playback").setPlayerPauseTimeout(client, player);
        } else if (
            key !== "pause" &&
            player.idleTimeout &&
            player._idleTimeoutReason ===
                (key === "listeners" ? "empty" : "idle")
        ) {
            const playback = require("../utils/playback");
            const reason = player._idleTimeoutReason;
            playback.clearPlayerIdleTimeout(player, data);
            await playback.setPlayerIdleTimeout(
                client,
                player,
                data,
                reason
            );
        }
    }
    return interaction.reply(
        noticePayload(
            `The ${key} timeout is now ${formatDuration(settings.timeouts[key])}.`
        )
    );
}

async function setAnnouncementChannel(interaction) {
    if (!isServerAdmin(interaction.member)) {
        return interaction.reply(
            noticePayload(
                "Only a server administrator can change the announcement channel.",
                NOTICE_COLOR_ERROR
            )
        );
    }
    const mention = interaction.message?.mentions?.channels?.first?.();
    const match = getValue(interaction).match(/<#?(\d{17,20})>?/);
    const id = mention?.id || match?.[1];
    const channel = id
        ? interaction.guild.channels.cache.get(id) ||
          (await interaction.guild.channels.fetch(id))
        : null;
    if (
        !channel ||
        channel.guildId !== interaction.guild.id ||
        !channel.isTextBased() ||
        typeof channel.send !== "function"
    ) {
        return interaction.reply(
            noticePayload("Choose a text channel in this server.", NOTICE_COLOR_ERROR)
        );
    }
    const data = getGuildData(interaction.guild.id);
    data.announcementChannelId = channel.id;
    getServerSettings(data).announcementChannelId = channel.id;
    await saveSettings(interaction, data);
    return interaction.reply(
        noticePayload(
            `Announcements for new sessions will be sent to ${channel}.`
        )
    );
}

async function setPreferredBots(interaction) {
    if (!isServerAdmin(interaction.member)) {
        return interaction.reply(
            noticePayload(
                "Only a server administrator can change preferred bots.",
                NOTICE_COLOR_ERROR
            )
        );
    }
    const value = getValue(interaction);
    const data = getGuildData(interaction.guild.id);
    const settings = getServerSettings(data);
    if (!value || value.toLowerCase() === "reset") {
        settings.preferredBotIds = [];
    } else {
        const ids = [...value.matchAll(/<@!?(\d{17,20})>/g)].map((match) => match[1]);
        if (!ids.length) {
            return interaction.reply(
                noticePayload(
                    "Mention one or more Euphie bots, or use `reset`.",
                    NOTICE_COLOR_ERROR
                )
            );
        }
        settings.preferredBotIds = [...new Set(ids)];
    }
    await saveSettings(interaction, data);
    return interaction.reply(
        noticePayload(
            settings.preferredBotIds.length
                ? `Preferred bot order saved: ${settings.preferredBotIds.map((id) => `<@${id}>`).join(", ")}.`
                : "Preferred bot order reset."
        )
    );
}

async function setDashboardAccess(interaction) {
    if (!isServerAdmin(interaction.member)) {
        return interaction.reply(
            noticePayload(
                "Only a server administrator can change dashboard statistics access.",
                NOTICE_COLOR_ERROR
            )
        );
    }
    const value = getValue(interaction).toLowerCase();
    if (!["everyone", "none", "default"].includes(value)) {
        return interaction.reply(
            noticePayload("Choose `everyone`, `none`, or `default`.", NOTICE_COLOR_ERROR)
        );
    }
    const data = getGuildData(interaction.guild.id);
    getServerSettings(data).dashboardStatisticsAccess = value;
    await saveSettings(interaction, data);
    return interaction.reply(
        noticePayload(`Dashboard statistics access set to \`${value}\`.`)
    );
}

function getModeCommand(name, aliases, description, key) {
    return createCommand(name, description, aliases, (interaction) =>
        changeMode(interaction, key)
    );
}

module.exports = {
    commands: [
        createCommand("session-mode", "View session mode settings", ["session mode", "sessionmode"], async (interaction) => {
            const settings = getServerSettings(getGuildData(interaction.guild.id));
            const embed = new EmbedBuilder()
                .setColor(0x2b2d31)
                .setTitle("Session Mode Settings")
                .setDescription(
                    [
                        `Session mode: ${settings.sessionMode}`,
                        `Permission mode: ${settings.permissionMode}`,
                        `Properties mode: ${settings.propertiesMode}`,
                        `Properties combine mode: ${settings.propertiesCombineMode}`,
                    ].join("\n")
                );
            return interaction.reply({ embeds: [embed] });
        }),
        getModeCommand("session-mode-set", ["session mode set", "sessions mode set", "set sessions mode", "set session mode"], "Set the session control mode", "sessionMode"),
        getModeCommand("permission-mode-set", ["permission mode set", "permissions mode set", "set permission mode", "set permissions mode"], "Set the permission mode", "permissionMode"),
        getModeCommand("properties-mode-set", ["properties mode set", "set properties mode", "settings mode set", "set settings mode"], "Set the properties mode", "propertiesMode"),
        getModeCommand("properties-combine-mode-set", ["properties combine mode set", "set properties combine mode", "settings combine mode set", "set settings combine mode"], "Set the properties combine mode", "propertiesCombineMode"),
        createCommand("command-enable", "Enable a disabled server command", ["command enable", "enable command", "enablecommand", "commandenable"], (interaction) => changeCommandAvailability(interaction, "enable")),
        createCommand("command-toggle", "Toggle a server command", ["command toggle", "toggle command", "togglecommand", "commandtoggle"], (interaction) => changeCommandAvailability(interaction, "toggle")),
        createCommand("command-disable", "Disable a server command", ["command disable", "disable command", "disablecommand", "commanddisable"], (interaction) => changeCommandAvailability(interaction, "disable")),
        createCommand("disabled-commands", "List disabled server commands", ["disabled commands"], (interaction) => changeCommandAvailability(interaction, "list")),
        createCommand("command-enable-all", "Enable all server commands", ["command enable all", "commandenable all", "commandenableall"], (interaction) => changeCommandAvailability(interaction, "enable-all")),
        createCommand("command-disable-all", "Disable all server commands", ["command disable all", "commanddisable all", "commanddisableall"], (interaction) => changeCommandAvailability(interaction, "disable-all")),
        createCommand("247", "Toggle 24/7 mode", ["24/7", "24/7 toggle", "endless session", "endless session toggle", "stay"], toggleTwentyFourSeven),
        createCommand("lock", "Lock or unlock the current session", [], toggleSessionLock),
        createCommand("timeouts", "View session timeout durations", [], async (interaction) => {
            const timeouts = getServerSettings(getGuildData(interaction.guild.id)).timeouts;
            const embed = new EmbedBuilder()
                .setColor(0x2b2d31)
                .setTitle("Session Timeouts")
                .setDescription(
                    Object.entries(timeouts)
                        .map(([type, duration]) => `**${type}**: ${formatDuration(duration)}`)
                        .join("\n")
                );
            return interaction.reply({ embeds: [embed] });
        }),
        createCommand("timeout-set", "Set a session timeout", ["timeout set", "set timeout"], setTimeoutValue),
        createCommand("auto-delete-toggle", "Toggle command-message deletion", ["auto delete toggle"], (interaction) => toggleServerSetting(interaction, "autoDeleteCommands", "Auto delete")),
        createCommand("page-delete-toggle", "Toggle paged-message deletion on timeout", ["page delete toggle"], (interaction) => toggleServerSetting(interaction, "pageDeleteOnTimeout", "Page delete")),
        createCommand("multi-bot-ownership", "Toggle multiple bot session ownership", ["multi bot ownership", "multibot ownership", "multibotownership"], (interaction) => toggleServerSetting(interaction, "multiBotOwnership", "Multi bot ownership")),
        createCommand("announce-channel-set", "Set the default announcement channel", ["announce channel set"], setAnnouncementChannel),
        createCommand("preferred-bots-server", "Set the preferred server bot order", ["preferred bots server", "preferred order server", "preferred order guild", "preferred bot server", "preferred bots guild", "preferred bot guild"], setPreferredBots),
        createCommand("announce-channel-reset", "Reset the default announcement channel", ["announce channel reset"], async (interaction) => {
            if (!isServerAdmin(interaction.member)) {
                return interaction.reply(
                    noticePayload(
                        "Only a server administrator can change the announcement channel.",
                        NOTICE_COLOR_ERROR
                    )
                );
            }
            const data = getGuildData(interaction.guild.id);
            data.announcementChannelId = null;
            getServerSettings(data).announcementChannelId = null;
            await saveSettings(interaction, data);
            return interaction.reply(
                noticePayload("The default announcement channel was reset.")
            );
        }),
        createCommand("page-replace-delete-toggle", "Toggle paged-message deletion when replaced", ["page replace delete toggle"], (interaction) => toggleServerSetting(interaction, "pageDeleteOnReplace", "Page replace delete")),
        createCommand("dashboard-statistics-access", "Set dashboard statistics access", ["dashboard statistics access", "dashboard set statistics access", "set dashboard statistics access", "dashboard statistics access set"], setDashboardAccess),
    ],
};
