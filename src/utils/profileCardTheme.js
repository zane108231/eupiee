const { getDB, isDBConnected } = require("./database");

const SETTING_ID = "christmasProfileCard";

let christmasProfileEnabled = false;
let settingLoaded = false;

async function getChristmasProfileEnabled() {
    if (settingLoaded) return christmasProfileEnabled;
    if (!isDBConnected()) {
        throw new Error("MongoDB must be connected to load the profile-card theme.");
    }

    const setting = await getDB()
        .collection("globalSettings")
        .findOne({ _id: SETTING_ID });
    christmasProfileEnabled = setting?.enabled === true;
    settingLoaded = true;
    return christmasProfileEnabled;
}

async function setChristmasProfileEnabled(enabled, updatedBy) {
    if (typeof enabled !== "boolean") {
        throw new TypeError("The Christmas profile-card setting must be a boolean.");
    }
    if (!isDBConnected()) {
        throw new Error("MongoDB must be connected to update the profile-card theme.");
    }

    await getDB()
        .collection("globalSettings")
        .updateOne(
            { _id: SETTING_ID },
            {
                $set: {
                    enabled,
                    updatedBy: String(updatedBy || ""),
                    updatedAt: Date.now(),
                },
            },
            { upsert: true }
        );

    christmasProfileEnabled = enabled;
    settingLoaded = true;
    return christmasProfileEnabled;
}

module.exports = {
    getChristmasProfileEnabled,
    setChristmasProfileEnabled,
};
