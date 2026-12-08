const BASS_BOOST_LEVELS = Object.freeze({
    default: [0.08, 0.06, 0.04, 0.02],
    soft: [0.14, 0.11, 0.08, 0.04],
    hard: [0.25, 0.2, 0.14, 0.08],
    extreme: [0.4, 0.32, 0.22, 0.12],
    unbearable: [0.6, 0.48, 0.32, 0.18],
});

function createBassBoostEqualizer(level) {
    const gains = BASS_BOOST_LEVELS[level];
    if (!gains) return null;

    return Array.from({ length: 15 }, (_, band) => ({
        band,
        gain: gains[band] || 0,
    }));
}

async function prepareFilters(player, add) {
    const filters = player?.filters;
    if (!filters || typeof filters.updateFilters !== "function") {
        throw new Error("Audio filters are not available for this player.");
    }

    if (!add) {
        if (typeof filters.clearFilters !== "function") {
            throw new Error("This player cannot reset its existing audio filters.");
        }
        await filters.clearFilters();
    }

    return filters;
}

async function applyEightD(player, speed, add) {
    const filters = await prepareFilters(player, add);
    filters._8d = true;
    filters.rotation = { rotationHz: speed / 20 };
    await filters.updateFilters();
}

async function disableEightD(player) {
    const filters = player?.filters;
    if (!filters || typeof filters.updateFilters !== "function") {
        throw new Error("Audio filters are not available for this player.");
    }
    filters._8d = null;
    filters.rotation = null;
    await filters.updateFilters();
}

async function applyBassBoost(player, level, add) {
    const filters = await prepareFilters(player, add);
    const equalizer = createBassBoostEqualizer(level);
    if (!equalizer) throw new Error(`Unknown bass boost level: ${level}`);
    filters.bassboost = level;
    filters.equalizer = equalizer;
    await filters.updateFilters();
}

module.exports = {
    BASS_BOOST_LEVELS,
    createBassBoostEqualizer,
    applyEightD,
    disableEightD,
    applyBassBoost,
};
