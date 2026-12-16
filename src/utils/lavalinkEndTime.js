const { Rest } = require("riffy/build/structures/Rest");

const PATCHED = Symbol.for("euphire.lavalinkEndTimePatched");

function getSpotifyTrimEndTime(track) {
    const endTime = Number(track?.info?.spotifyTrimEndMs);
    return Number.isSafeInteger(endTime) && endTime > 0 ? endTime : null;
}

function installLavalinkEndTimeSupport(RestClass = Rest) {
    const prototype = RestClass.prototype;
    if (prototype[PATCHED]) return;

    const originalUpdatePlayer = prototype.updatePlayer;
    if (typeof originalUpdatePlayer !== "function") {
        throw new TypeError("Riffy REST client does not expose updatePlayer().");
    }

    prototype.updatePlayer = function updatePlayerWithEndTime(options) {
        const trackToPlay = options?.data?.track;
        if (this.version !== "v4" || trackToPlay?.encoded == null) {
            return originalUpdatePlayer.call(this, options);
        }

        const player = this.riffy?.players?.get(options.guildId);
        const endTime = getSpotifyTrimEndTime(player?.current);
        return originalUpdatePlayer.call(this, {
            ...options,
            data: {
                ...options.data,
                endTime,
            },
        });
    };

    Object.defineProperty(prototype, PATCHED, { value: true });
}

module.exports = {
    getSpotifyTrimEndTime,
    installLavalinkEndTimeSupport,
};
