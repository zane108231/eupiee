const DEFAULT_SERVER_SETTINGS = Object.freeze({
    disabledCommands: [],
    enabledCommands: [],
    sessionLocked: false,
    autoDeleteCommands: false,
    pageDeleteOnTimeout: false,
    pageDeleteOnReplace: false,
    multiBotOwnership: false,
    announcementChannelId: null,
    preferredBotIds: [],
    dashboardStatisticsAccess: "default",
    sessionMode: "user",
    permissionMode: "server",
    propertiesMode: "server",
    propertiesCombineMode: "prefer server",
    timeouts: {
        playing: 180000,
        listeners: 180000,
        pause: 1200000,
    },
});

function getServerSettings(guildData) {
    if (!guildData.serverSettings || typeof guildData.serverSettings !== "object") {
        guildData.serverSettings = {};
    }
    const settings = guildData.serverSettings;
    for (const [key, value] of Object.entries(DEFAULT_SERVER_SETTINGS)) {
        if (settings[key] === undefined) {
            settings[key] = Array.isArray(value)
                ? [...value]
                : value && typeof value === "object"
                  ? { ...value }
                  : value;
        }
    }
    settings.timeouts = {
        ...DEFAULT_SERVER_SETTINGS.timeouts,
        ...(settings.timeouts || {}),
    };
    if (!["server", "user"].includes(settings.sessionMode)) {
        settings.sessionMode = DEFAULT_SERVER_SETTINGS.sessionMode;
    }
    if (!["user", "server", "combine"].includes(settings.permissionMode)) {
        settings.permissionMode = DEFAULT_SERVER_SETTINGS.permissionMode;
    }
    if (!["user", "server", "combine"].includes(settings.propertiesMode)) {
        settings.propertiesMode = DEFAULT_SERVER_SETTINGS.propertiesMode;
    }
    if (!["prefer user", "prefer server"].includes(settings.propertiesCombineMode)) {
        settings.propertiesCombineMode =
            DEFAULT_SERVER_SETTINGS.propertiesCombineMode;
    }
    return settings;
}

function isCommandDisabled(guildData, commandName) {
    const settings = getServerSettings(guildData);
    const disabled = settings.disabledCommands;
    const normalized = String(commandName || "").toLowerCase();
    const alwaysAvailable = new Set([
        "help",
        "command-enable",
        "command-enable-all",
        "command-disable",
        "command-disable-all",
        "command-toggle",
        "disabled-commands",
    ]);
    if (
        disabled.includes("*") &&
        (alwaysAvailable.has(normalized) ||
            settings.enabledCommands.includes(normalized))
    ) {
        return false;
    }
    return (
        disabled.includes("*") ||
        disabled.some((name) => String(name).toLowerCase() === normalized)
    );
}

function getPreferredAvailableBotId(settings, coordinator, guildId) {
    for (const discordUserId of settings.preferredBotIds || []) {
        const client = coordinator
            .getAllClients()
            .find((candidate) => candidate.user?.id === discordUserId);
        if (client && coordinator.isBotAvailable(client.botId, guildId)) {
            return client.botId;
        }
    }
    return null;
}

module.exports = {
    DEFAULT_SERVER_SETTINGS,
    getServerSettings,
    getPreferredAvailableBotId,
    isCommandDisabled,
};
