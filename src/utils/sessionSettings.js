const DEFAULT_SESSION_SETTINGS = Object.freeze({
    maxTrackLength: null,
    minTrackLength: null,
    voteSkipEnabled: true,
    voteSkipPercentage: 50,
    maxPlaylistLength: null,
    maxPlaylistTracks: null,
    maxUserTracks: null,
    maxUserTracksLength: null,
    defaultVolume: 75,
    defaultAutoplay: false,
    defaultRepeatQueue: false,
    defaultSelectRandom: false,
    defaultShuffleRepeat: false,
    defaultRemoveAfterPlayed: false,
    searchType: "spotify",
    blacklistedTitles: [],
    blacklistedAuthors: [],
    textAnnounce: true,
    textAnnounceExtended: false,
    textAnnounceAutoDelete: false,
    stageAnnounce: false,
    stageAnnounceTemplate: "${track.title}",
    voiceStatusAnnounce: false,
    voiceStatusAnnounceTemplate: "Playing: ${track.title} by ${track.author}",
    voiceStatusDefault: "",
    voiceAnnounce: true,
});

function getSettingsByScope(guildData) {
    if (!guildData.settingsByScope || typeof guildData.settingsByScope !== "object") {
        guildData.settingsByScope = { server: {}, session: {}, self: {} };
    }
    for (const scope of ["server", "session", "self"]) {
        if (
            !guildData.settingsByScope[scope] ||
            typeof guildData.settingsByScope[scope] !== "object"
        ) {
            guildData.settingsByScope[scope] = {};
        }
    }
    return guildData.settingsByScope;
}

function getSessionOverrides(guildData, voiceChannelId) {
    const scopes = getSettingsByScope(guildData);
    const stored = scopes.session;
    const legacy = {};
    for (const [key, value] of Object.entries(stored)) {
        if (Object.prototype.hasOwnProperty.call(DEFAULT_SESSION_SETTINGS, key)) {
            legacy[key] = value;
        }
    }
    const session = voiceChannelId ? stored[voiceChannelId] || {} : {};
    return { ...legacy, ...session };
}

function getEffectiveSessionSettings(guildData, userId, voiceChannelId) {
    const scopes = getSettingsByScope(guildData);
    return {
        ...DEFAULT_SESSION_SETTINGS,
        ...scopes.server,
        ...getSessionOverrides(guildData, voiceChannelId),
        ...(userId ? scopes.self[userId] || {} : {}),
    };
}

module.exports = {
    DEFAULT_SESSION_SETTINGS,
    getEffectiveSessionSettings,
    getSessionOverrides,
    getSettingsByScope,
};
